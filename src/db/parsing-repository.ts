import { randomUUID } from "node:crypto";
import { DocumentError } from "../modules/documents/errors";
import { PageCrypto } from "../modules/parsing/crypto";
import { completed, MAX_BLOCKS, type Claim, type ExtractedBlock, type ParseErrorCode, type ParseJob, type SourceType, type StoredBlock } from "../modules/parsing/types";
import { canManageRecord, documentReadableSql, LEGACY_LOCAL_ACTOR, type DocumentAccessScope } from "./authz";
import type { SqlConnection, SqlPool } from "./repository";

// Kept independent from the parser import so HTTP requests never load the PDF engine.
// 每种格式各有一份解析器版本；入队时按文档 source_type 选定，publish 时按同值校验。
export const PARSER_VERSIONS: Record<SourceType, string> = {
  pdf: "pdfjs-6.5.438/lines-v1",
  docx: "mammoth-1.13.1/blocks-v1",
  md: "markdown-native/blocks-v1",
  txt: "text-native/lines-v1",
  xlsx: "xlsx-0.18.5/blocks-v1",
};

const fields = `j.id, j.document_id AS "documentId", j.status, j.parser_version AS "parserVersion",
  j.page_count AS "pageCount", j.progress_pages AS "progressPages", j.total_pages AS "totalPages",
  j.attempts, j.error_code AS "errorCode",
  j.updated_at::text AS "updatedAt", j.completed_at::text AS "completedAt"`;

const readable = documentReadableSql("d", 2, 3, 4);

export class PgParsing {
  constructor(private readonly pool: SqlPool) {}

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

  private async accessibleByUser(client: SqlConnection, id: string, actor: DocumentAccessScope) {
    const { rows } = await client.query<{
      id: string;
      storageKey: string;
      ownerId: string;
      shareScope: string;
      departmentId: string | null;
      sourceType: SourceType;
    }>(`SELECT d.id, d.storage_key AS "storageKey", d.owner_id AS "ownerId", d.source_type AS "sourceType",
        d.share_scope AS "shareScope", d.department_id AS "departmentId"
      FROM eap.documents d
      WHERE d.id = $1 AND d.status = 'stored' AND ${readable}
      FOR UPDATE OF d`, [id, actor.userKey, actor.departmentIds, actor.managedDepartmentIds]);
    return rows[0] ?? null;
  }

  // 后台解析 worker 使用受限服务身份：要求文档仍在用且文档所有者仍具未撤销的有效读权 ACL。
  private async accessibleForWorker(client: SqlConnection, id: string, skip = false) {
    const { rows } = await client.query<{ id: string; storageKey: string; sourceType: SourceType }>(
      `SELECT d.id, d.storage_key AS "storageKey", d.source_type AS "sourceType"
      FROM eap.documents d
      WHERE d.id = $1 AND d.status = 'stored'
        AND EXISTS (
          SELECT 1 FROM eap.document_acl a
          WHERE a.document_id = d.id AND a.subject_type = 'user'
            AND a.subject_id = d.owner_id AND a.can_read = true AND a.revoked_at IS NULL
        )
      FOR UPDATE OF d ${skip ? "SKIP LOCKED" : ""}`, [id]);
    return rows[0] ?? null;
  }

  async enqueue(id: string, actor: DocumentAccessScope = LEGACY_LOCAL_ACTOR): Promise<ParseJob> {
    return this.tx(async (client) => {
      const doc = await this.accessibleByUser(client, id, actor);
      if (!doc) throw new DocumentError("not_found");
      if (!canManageRecord(actor, doc)) throw new DocumentError("permission_denied");
      const old = await client.query<ParseJob>(`SELECT ${fields} FROM eap.document_parse_jobs j WHERE document_id=$1 FOR UPDATE`, [id]);
      if (old.rows[0]) {
        const job = old.rows[0];
        if (job.status !== "failed") return job;
        if (job.attempts >= 1000) throw new DocumentError("database_failed");
        const result = await client.query<ParseJob>(`UPDATE eap.document_parse_jobs j
          SET status='queued', error_code=NULL, completed_at=NULL, progress_pages=0, total_pages=0, updated_at=now()
          WHERE id=$1 RETURNING ${fields}`, [job.id]);
        return result.rows[0];
      }
      const result = await client.query<ParseJob>(`INSERT INTO eap.document_parse_jobs AS j
        (id,document_id,parser_version) VALUES ($1,$2,$3) RETURNING ${fields}`,
        [randomUUID(), id, PARSER_VERSIONS[doc.sourceType] ?? PARSER_VERSIONS.pdf]);
      return result.rows[0];
    });
  }

  async status(id: string, actor: DocumentAccessScope = LEGACY_LOCAL_ACTOR): Promise<ParseJob | null> {
    return this.tx(async (client) => {
      if (!await this.accessibleByUser(client, id, actor)) throw new DocumentError("not_found");
      const { rows } = await client.query<ParseJob>(`SELECT ${fields} FROM eap.document_parse_jobs j WHERE document_id=$1`, [id]);
      return rows[0] ?? null;
    });
  }

  async claim(): Promise<Claim | null> {
    return this.tx(async (client) => {
      const candidates = await client.query<{ id: string; documentId: string }>(`SELECT id,document_id AS "documentId"
        FROM eap.document_parse_jobs WHERE status='queued' OR (status='running' AND lease_until < now())
        ORDER BY created_at,id LIMIT 20`);
      for (const candidate of candidates.rows) {
        const doc = await this.accessibleForWorker(client, candidate.documentId, true);
        if (!doc) continue;
        const token = randomUUID();
        const { rows } = await client.query<Claim>(`UPDATE eap.document_parse_jobs j
          SET status='running', attempts=attempts+1, execution_token=$2,
            lease_until=now()+interval '90 seconds', updated_at=now(), completed_at=NULL, error_code=NULL,
            progress_pages=0, total_pages=0
          WHERE id=$1 AND attempts < 1000
            AND (status='queued' OR (status='running' AND lease_until < now()))
          RETURNING ${fields}, execution_token AS token`, [candidate.id, token]);
        if (rows[0]) return { ...rows[0], storageKey: doc.storageKey, sourceType: doc.sourceType };
      }
      return null;
    });
  }

  async publish(claim: Claim, blocks: ExtractedBlock[], crypto: PageCrypto) {
    if (!blocks.length || blocks.length > MAX_BLOCKS || blocks.reduce((n, b) => n + Buffer.byteLength(b.text), 0) > 5242880) {
      throw new DocumentError("database_failed");
    }
    const encrypted = blocks.map((block) => ({
      ...block,
      ciphertext: crypto.encrypt(block.text, { documentId: claim.documentId, jobId: claim.id, blockIndex: block.blockIndex }),
    }));
    return this.tx(async (client) => {
      if (!await this.accessibleForWorker(client, claim.documentId)) return false;
      const active = await client.query(`SELECT id FROM eap.document_parse_jobs
        WHERE id=$1 AND status='running' AND execution_token=$2 AND lease_until>now() FOR UPDATE`, [claim.id, claim.token]);
      if (!active.rows[0]) return false;
      await client.query("DELETE FROM eap.document_blocks WHERE document_id=$1", [claim.documentId]);
      for (const block of encrypted) {
        await client.query(`INSERT INTO eap.document_blocks
          (document_id,job_id,block_index,locator_type,locator_label,text_ciphertext,text_length,extraction_status)
          VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`, [
          claim.documentId, claim.id, block.blockIndex, block.locatorType, block.locatorLabel,
          block.ciphertext, [...block.text].length, block.extractionStatus,
        ]);
      }
      // Contiguous blocks are part of the publication contract, not merely a UI assumption.
      if (new Set(blocks.map((b) => b.blockIndex)).size !== blocks.length
        || blocks.some((b, i) => b.blockIndex !== i + 1)) throw new DocumentError("database_failed");
      const empty = blocks.filter((b) => b.extractionStatus === "no_text").length;
      await client.query(`UPDATE eap.document_parse_jobs SET status=$3,page_count=$4,
        progress_pages=$4,total_pages=$4,
        execution_token=NULL,lease_until=NULL,completed_at=now(),updated_at=now()
        WHERE id=$1 AND execution_token=$2`, [claim.id, claim.token,
        empty === blocks.length ? "no_text" : empty ? "partial" : "succeeded", blocks.length]);
      return true;
    });
  }

  async progress(claim: Claim, block: number, total: number) {
    const safeTotal = Math.max(0, Math.min(MAX_BLOCKS, Math.floor(total)));
    const safeBlock = Math.max(0, Math.min(safeTotal, Math.floor(block)));
    return this.tx(async (client) => {
      // 仅当仍是本次领取的运行中任务时才写入，避免竞态覆盖已完成状态。
      const { rows } = await client.query<{ id: string }>(`UPDATE eap.document_parse_jobs
        SET progress_pages=$3,total_pages=$4,updated_at=now()
        WHERE id=$1 AND execution_token=$2 AND status='running' AND lease_until>now() RETURNING id`,
        [claim.id, claim.token, safeBlock, safeTotal]);
      return Boolean(rows[0]);
    });
  }

  async fail(claim: Claim, code: ParseErrorCode, pages = 0) {
    // 仅超块数失败会带实际块数；越界或非法值回落为 0，避免违反列约束。
    const total = Number.isInteger(pages) && pages > 0 && pages <= 100000 ? pages : 0;
    return this.tx(async (client) => {
      if (!await this.accessibleForWorker(client, claim.documentId)) return false;
      const { rows } = await client.query(`UPDATE eap.document_parse_jobs SET status='failed',error_code=$3,
        progress_pages=0,total_pages=$4,
        execution_token=NULL,lease_until=NULL,completed_at=now(),updated_at=now()
        WHERE id=$1 AND execution_token=$2 AND status='running' AND lease_until>now() RETURNING id`, [claim.id, claim.token, code, total]);
      return Boolean(rows[0]);
    });
  }

  async block(id: string, blockIndex: number, actor: DocumentAccessScope = LEGACY_LOCAL_ACTOR): Promise<StoredBlock> {
    return this.tx(async (client) => {
      if (!await this.accessibleByUser(client, id, actor)) throw new DocumentError("not_found");
      const { rows } = await client.query<StoredBlock>(`SELECT b.document_id AS "documentId",b.job_id AS "jobId",
        b.block_index AS "blockIndex",b.locator_type AS "locatorType",b.locator_label AS "locatorLabel",
        b.text_ciphertext AS "textCiphertext",b.text_length AS "textLength",
        b.extraction_status AS "extractionStatus",j.status FROM eap.document_blocks b
        JOIN eap.document_parse_jobs j ON j.id=b.job_id WHERE b.document_id=$1 AND b.block_index=$2`, [id, blockIndex]);
      const row = rows[0] as StoredBlock & { status: ParseJob["status"] };
      if (!row || !completed(row.status)) throw new DocumentError("not_found");
      return row;
    });
  }
}
