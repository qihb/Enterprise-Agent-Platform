import { DocumentError, LOCAL_OWNER } from "../modules/documents/errors";
import { CHUNK_MAX_COUNT } from "../modules/qa/chunking";
import type { ChunkCrypto } from "../modules/qa/crypto";
import type { SqlConnection, SqlPool } from "./repository";

export type ChunkInput = { pageNumber: number; chunkIndex: number; text: string; embedding: number[] | null };
export type ChunkBatch = {
  documentId: string;
  jobId: string;
  chunks: ChunkInput[];
  embeddingModel: string | null;
  embeddingVersion: string | null;
};

export class PgQa {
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

  private async accessible(client: SqlConnection, id: string) {
    const { rows } = await client.query<{ id: string }>(`SELECT d.id FROM eap.documents d
      JOIN eap.document_acl a ON a.document_id = d.id
      WHERE d.id = $1 AND d.owner_id = $2 AND d.status = 'stored'
        AND a.subject_id = $2 AND a.can_read FOR UPDATE OF d`, [id, LOCAL_OWNER]);
    return rows[0] ?? null;
  }

  // 整篇替换：先按文档清空旧块，再写入本次分块，避免解析重跑留下重叠或过期片段。
  async replaceChunks(batch: ChunkBatch, crypto: ChunkCrypto) {
    const { documentId, jobId, chunks, embeddingModel, embeddingVersion } = batch;
    if (chunks.length > CHUNK_MAX_COUNT
      || new Set(chunks.map((chunk) => chunk.chunkIndex)).size !== chunks.length
      || chunks.some((chunk, index) => chunk.chunkIndex !== index
        || !Number.isInteger(chunk.pageNumber) || chunk.pageNumber < 1 || chunk.pageNumber > 200
        || chunk.text.length < 1 || [...chunk.text].length > 1048576)
      || (chunks.some((chunk) => chunk.embedding) && !(embeddingModel && embeddingVersion))) {
      throw new DocumentError("database_failed");
    }
    const encrypted = chunks.map((chunk) => ({
      ...chunk,
      ciphertext: crypto.encrypt(chunk.text, { documentId, jobId, pageNumber: chunk.pageNumber, chunkIndex: chunk.chunkIndex }),
    }));
    return this.tx(async (client) => {
      if (!await this.accessible(client, documentId)) return false;
      await client.query("DELETE FROM eap.document_chunks WHERE document_id = $1", [documentId]);
      for (const chunk of encrypted) {
        await client.query(`INSERT INTO eap.document_chunks
          (document_id,job_id,page_no,chunk_index,text_cipher,search_text,char_count,embedding,embedding_model,embedding_version)
          VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`, [
          documentId, jobId, chunk.pageNumber, chunk.chunkIndex, chunk.ciphertext, chunk.text, [...chunk.text].length,
          chunk.embedding ? `[${chunk.embedding.join(",")}]` : null,
          chunk.embedding ? embeddingModel : null,
          chunk.embedding ? embeddingVersion : null,
        ]);
      }
      return true;
    });
  }
}
