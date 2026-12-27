import { randomUUID } from "node:crypto";
import type { QueryStats } from "../modules/agent/types";
import { DocumentError } from "../modules/documents/errors";
import { MAX_BLOCKS, type LocatorType } from "../modules/parsing/types";
import { CHUNK_MAX_COUNT } from "../modules/qa/chunking";
import type { ChunkCrypto } from "../modules/qa/crypto";
import { documentReadableSql, LEGACY_LOCAL_ACTOR, type DocumentAccessScope } from "./authz";
import type { SqlConnection, SqlPool } from "./repository";

export type ChunkInput = { blockIndex: number; chunkIndex: number; text: string; embedding: number[] | null };
export type ChunkBatch = {
  documentId: string;
  jobId: string;
  chunks: ChunkInput[];
  embeddingModel: string | null;
  embeddingVersion: string | null;
};

// 召回命中：携带解密所需的定位信息（块序号 + 定位符）与引文用的文件名，正文仍以密文返回，由上层按需解密。
export type ChunkHit = {
  documentId: string;
  jobId: string;
  blockIndex: number;
  locatorType: LocatorType;
  locatorLabel: string | null;
  chunkIndex: number;
  filename: string;
  textCipher: Buffer;
};
export type KeywordHit = ChunkHit & { similarity: number };
export type VectorHit = ChunkHit & { distance: number };
export type RecallInput = { documentId?: string | null; limit: number };

export const RECALL_LIMIT_MAX = 100;

const hitFields = `c.document_id AS "documentId", c.job_id AS "jobId", c.block_index AS "blockIndex",
  c.chunk_index AS "chunkIndex", c.text_cipher AS "textCipher", d.filename AS "filename",
  b.locator_type AS "locatorType", b.locator_label AS "locatorLabel"`;
const hitJoins = `FROM eap.document_chunks c
  JOIN eap.documents d ON d.id = c.document_id
  JOIN eap.document_blocks b ON b.document_id = c.document_id AND b.block_index = c.block_index`;
// 先按实时身份 + 部门/用户 ACL（EXISTS 子查询，避免多条 ACL 产生重复行）圈定有权查看的资料，再在候选集内召回。
const hitVisible = `d.status = 'stored' AND ${documentReadableSql("d", 2, 3, 4)}`;
const hitScope = `($5::uuid IS NULL OR c.document_id = $5::uuid)`;

function assertRecall(limit: number) {
  if (!Number.isInteger(limit) || limit < 1 || limit > RECALL_LIMIT_MAX) throw new DocumentError("database_failed");
}

export class PgQa {
  constructor(
    private readonly pool: SqlPool,
    private readonly actor: DocumentAccessScope = LEGACY_LOCAL_ACTOR,
  ) {}

  private async tx<T>(run: (client: SqlConnection) => Promise<T>): Promise<T> {
    let client: SqlConnection | undefined;
    let committing = false;
    let destroy = false;
    try {
      client = await this.pool.connect();
      await client.query("BEGIN");
      const result = await run(client);
      committing = true;
      await client.query("COMMIT");
      return result;
    } catch (error) {
      try { await client?.query("ROLLBACK"); } catch { destroy = true; }
      if (committing) throw new DocumentError("save_uncertain");
      throw error instanceof DocumentError ? error : new DocumentError("database_failed");
    } finally { client?.release(destroy); }
  }

  private async read<T>(run: (client: SqlConnection) => Promise<T>): Promise<T> {
    let client: SqlConnection | undefined;
    try {
      client = await this.pool.connect();
      return await run(client);
    } catch (error) {
      throw error instanceof DocumentError ? error : new DocumentError("database_failed");
    } finally { client?.release(); }
  }

  // 后台索引 worker 受限服务身份：要求文档仍在用且文档所有者仍具未撤销的有效读权 ACL。
  private async accessibleForWorker(client: SqlConnection, id: string) {
    const { rows } = await client.query<{ id: string }>(`SELECT d.id FROM eap.documents d
      WHERE d.id = $1 AND d.status = 'stored'
        AND EXISTS (
          SELECT 1 FROM eap.document_acl a
          WHERE a.document_id = d.id AND a.subject_type = 'user'
            AND a.subject_id = d.owner_id AND a.can_read = true AND a.revoked_at IS NULL
        )
      FOR UPDATE OF d`, [id]);
    return rows[0] ?? null;
  }

  // 整篇替换：先按文档清空旧块，再写入本次分块，避免解析重跑留下重叠或过期片段。
  async replaceChunks(batch: ChunkBatch, crypto: ChunkCrypto) {
    const { documentId, jobId, chunks, embeddingModel, embeddingVersion } = batch;
    if (chunks.length > CHUNK_MAX_COUNT
      || new Set(chunks.map((chunk) => chunk.chunkIndex)).size !== chunks.length
      || chunks.some((chunk, index) => chunk.chunkIndex !== index
        || !Number.isInteger(chunk.blockIndex) || chunk.blockIndex < 1 || chunk.blockIndex > MAX_BLOCKS
        || chunk.text.length < 1 || [...chunk.text].length > 1048576)
      || (chunks.some((chunk) => chunk.embedding) && !(embeddingModel && embeddingVersion))) {
      throw new DocumentError("database_failed");
    }
    const encrypted = chunks.map((chunk) => ({
      ...chunk,
      ciphertext: crypto.encrypt(chunk.text, { documentId, jobId, blockIndex: chunk.blockIndex, chunkIndex: chunk.chunkIndex }),
    }));
    return this.tx(async (client) => {
      if (!await this.accessibleForWorker(client, documentId)) return false;
      await client.query("DELETE FROM eap.document_chunks WHERE document_id = $1", [documentId]);
      for (const chunk of encrypted) {
        await client.query(`INSERT INTO eap.document_chunks
          (document_id,job_id,block_index,chunk_index,text_cipher,search_text,char_count,embedding,embedding_model,embedding_version)
          VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`, [
          documentId, jobId, chunk.blockIndex, chunk.chunkIndex, chunk.ciphertext, chunk.text, [...chunk.text].length,
          chunk.embedding ? `[${chunk.embedding.join(",")}]` : null,
          chunk.embedding ? embeddingModel : null,
          chunk.embedding ? embeddingVersion : null,
        ]);
      }
      return true;
    });
  }

  // 单文档问答前的可见性确认：无权查看的资料一律按不存在处理，避免越权读取正文密文。
  async canRead(documentId: string): Promise<boolean> {
    return this.read(async (client) => {
      const { rows } = await client.query<{ id: string }>(`SELECT d.id FROM eap.documents d
        WHERE d.id = $1 AND ${hitVisible}`, [
        documentId, this.actor.userKey, this.actor.departmentIds, this.actor.managedDepartmentIds,
      ]);
      return Boolean(rows[0]);
    });
  }

  // 问答审计：只记录事件、作用范围（documentId 为 null 表示跨资料库）、命中的能力与成本计数，
  // 不含问题正文、检索片段明文或任何密钥。
  async recordQuery(documentId: string | null, capability: string, metrics: QueryStats | null = null) {
    return this.tx(async (client) => {
      await client.query(`INSERT INTO eap.audit_events (id, event_type, actor_id, document_id, capability, metrics)
        VALUES ($1,'document.queried',$2,$3,$4,$5)`, [
        randomUUID(), this.actor.userKey, documentId, capability, metrics ? JSON.stringify(metrics) : null,
      ]);
    });
  }

  async recordExternalBlocked(documentId: string | null, reason: string) {
    return this.tx(async (client) => {
      await client.query(`INSERT INTO eap.audit_events (id, event_type, actor_id, document_id, metrics)
        VALUES ($1,'security.external_blocked',$2,$3,$4)`, [
        randomUUID(), this.actor.userKey, documentId, JSON.stringify({ reason }),
      ]);
    });
  }

  // 关键词路：以 word_similarity 为主排序，先执行权限过滤再召回。
  async keywordHits(input: RecallInput & { query: string }): Promise<KeywordHit[]> {
    assertRecall(input.limit);
    return this.read(async (client) => {
      const { rows } = await client.query<KeywordHit>(`SELECT ${hitFields},
        similarity(c.search_text, $1) AS "similarity",
        word_similarity($1, c.search_text) AS "wordSimilarity"
        ${hitJoins}
        WHERE ${hitVisible} AND ${hitScope}
        ORDER BY "wordSimilarity" DESC, "similarity" DESC, c.document_id, c.chunk_index
        LIMIT $6`, [
        input.query, this.actor.userKey, this.actor.departmentIds, this.actor.managedDepartmentIds,
        input.documentId ?? null, input.limit,
      ]);
      return rows;
    });
  }

  // 块级读取：与召回走同一套身份 + ACL 可见性，越权读取的块一律取不到。
  async blockHits(input: { documentId: string; blockIndex: number }): Promise<ChunkHit[]> {
    if (!Number.isInteger(input.blockIndex) || input.blockIndex < 1 || input.blockIndex > MAX_BLOCKS) {
      throw new DocumentError("database_failed");
    }
    return this.read(async (client) => {
      const { rows } = await client.query<ChunkHit>(`SELECT ${hitFields}
        ${hitJoins}
        WHERE ${hitVisible} AND c.document_id = $1 AND c.block_index = $5
        ORDER BY c.chunk_index`, [
        input.documentId, this.actor.userKey, this.actor.departmentIds, this.actor.managedDepartmentIds,
        input.blockIndex,
      ]);
      return rows;
    });
  }

  // 向量路：按余弦距离取候选；先执行权限过滤再召回。
  async vectorHits(input: RecallInput & { embedding: number[] }): Promise<VectorHit[]> {
    assertRecall(input.limit);
    if (!Array.isArray(input.embedding) || input.embedding.length < 1 || input.embedding.length > 4096
      || !input.embedding.every((value) => Number.isFinite(value))) {
      throw new DocumentError("database_failed");
    }
    const vector = `[${input.embedding.join(",")}]`;
    return this.read(async (client) => {
      const { rows } = await client.query<VectorHit>(`SELECT ${hitFields},
        c.embedding <=> $1::vector AS "distance"
        ${hitJoins}
        WHERE ${hitVisible} AND c.embedding IS NOT NULL AND ${hitScope}
        ORDER BY "distance", c.document_id, c.chunk_index
        LIMIT $6`, [
        vector, this.actor.userKey, this.actor.departmentIds, this.actor.managedDepartmentIds,
        input.documentId ?? null, input.limit,
      ]);
      return rows;
    });
  }
}
