import { randomBytes, randomUUID } from "node:crypto";
import { createRequire } from "node:module";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { databaseUrl } from "./config";
import type { SqlPool } from "./repository";
import { PgParsing } from "./parsing-repository";
import { PgDocuments } from "./repository";
import { ChunkCrypto } from "../modules/qa/crypto";

type Pool = SqlPool & { query<T = Record<string, unknown>>(sql: string, args?: unknown[]): Promise<{ rows: T[] }>; end(): Promise<void> };
const urls = [process.env.EAP_TEST_MIGRATION_URL, process.env.EAP_TEST_APP_URL];
let admin: Pool;
let app: Pool;
const ids: string[] = [];
const modulePath = "./qa-repository";
const crypto = new ChunkCrypto(randomBytes(32).toString("hex"));
const vector = (seed = 0) => Array.from({ length: 512 }, (_, index) => seed + index / 512);

async function document(acl = true, owner = "local-demo") {
  const id = randomUUID();
  ids.push(id);
  await admin.query(`INSERT INTO eap.documents (id,owner_id,filename,storage_key,size_bytes,content_hash)
    VALUES ($1,$2,'qa-test.pdf',$3,100,$4)`, [id, owner, `${id}.pdf.enc`, randomBytes(32).toString("hex")]);
  if (acl) await admin.query("INSERT INTO eap.document_acl VALUES ($1,'local-demo',true)", [id]);
  return id;
}
async function repository() {
  const { PgQa } = await import(modulePath);
  return new PgQa(app);
}
const embedded = (pageNumber: number, chunkIndex: number, text: string) => ({ pageNumber, chunkIndex, text, embedding: vector(chunkIndex) });

describe.skipIf(urls.some((url) => !url))("真实分块落库（仅专用测试库）", () => {
  beforeAll(async () => {
    for (const url of urls) if (new URL(databaseUrl(url)).pathname !== "/eap_v1_test") throw new Error("仅允许测试库");
    const { Pool } = createRequire(import.meta.url)("pg");
    admin = new Pool({ connectionString: urls[0], max: 1 });
    app = new Pool({ connectionString: urls[1], max: 3, statement_timeout: 5000 });
  });
  afterEach(async () => {
    const owned = ids.splice(0);
    if (!owned.length) return;
    await admin.query("DELETE FROM eap.document_chunks WHERE document_id = ANY($1::uuid[])", [owned]);
    await admin.query("DELETE FROM eap.document_pages WHERE document_id = ANY($1::uuid[])", [owned]);
    await admin.query("DELETE FROM eap.document_parse_jobs WHERE document_id = ANY($1::uuid[])", [owned]);
    await admin.query("DELETE FROM eap.audit_events WHERE document_id = ANY($1::uuid[])", [owned]);
    await admin.query("DELETE FROM eap.document_acl WHERE document_id = ANY($1::uuid[])", [owned]);
    await admin.query("DELETE FROM eap.documents WHERE id = ANY($1::uuid[])", [owned]);
  });
  afterAll(async () => { await app?.end(); await admin?.end(); });

  it("分块加密落库，明文不入库，带嵌入三列同时写入", async () => {
    const id = await document();
    const job = await new PgParsing(app).enqueue(id);
    const ok = await (await repository()).replaceChunks({
      documentId: id, jobId: job.id,
      chunks: [embedded(1, 0, "第一块正文"), embedded(1, 1, "第二块正文")],
      embeddingModel: "Xenova/bge-small-zh-v1.5", embeddingVersion: "local-cls-normalized-v1",
    }, crypto);
    expect(ok).toBe(true);
    const rows = await admin.query<{ chunk_index: number; text_cipher: Buffer; search_text: string; char_count: number; dim: number; model: string; version: string; page_no: number }>(
      `SELECT chunk_index, text_cipher, search_text, char_count, vector_dims(embedding) AS dim,
        embedding_model AS model, embedding_version AS version, page_no
       FROM eap.document_chunks WHERE document_id = $1 ORDER BY chunk_index`, [id]);
    expect(rows.rows).toHaveLength(2);
    expect(rows.rows.map((row) => row.chunk_index)).toEqual([0, 1]);
    expect(rows.rows.map((row) => row.page_no)).toEqual([1, 1]);
    expect(rows.rows[0]).toMatchObject({ search_text: "第一块正文", char_count: 5, dim: 512,
      model: "Xenova/bge-small-zh-v1.5", version: "local-cls-normalized-v1" });
    expect(rows.rows[0].text_cipher.includes(Buffer.from("第一块正文"))).toBe(false);
    expect(crypto.decrypt(rows.rows[1].text_cipher, { documentId: id, jobId: job.id, pageNumber: 1, chunkIndex: 1 })).toBe("第二块正文");
  });

  it("无嵌入时三列留空，关键词检索仍可用", async () => {
    const id = await document();
    const job = await new PgParsing(app).enqueue(id);
    await (await repository()).replaceChunks({
      documentId: id, jobId: job.id,
      chunks: [{ pageNumber: 2, chunkIndex: 0, text: "仅关键词可召回", embedding: null }],
      embeddingModel: null, embeddingVersion: null,
    }, crypto);
    const row = (await admin.query<{ embedding: null; model: null; version: null; search_text: string }>(
      "SELECT embedding, embedding_model AS model, embedding_version AS version, search_text FROM eap.document_chunks WHERE document_id = $1", [id])).rows[0];
    expect(row).toMatchObject({ embedding: null, model: null, version: null, search_text: "仅关键词可召回" });
  });

  it("重复写入整篇替换旧块", async () => {
    const id = await document();
    const job = await new PgParsing(app).enqueue(id);
    const repo = await repository();
    await repo.replaceChunks({ documentId: id, jobId: job.id,
      chunks: [embedded(1, 0, "旧一块"), embedded(1, 1, "旧二块"), embedded(1, 2, "旧三块")],
      embeddingModel: "m", embeddingVersion: "v" }, crypto);
    await repo.replaceChunks({ documentId: id, jobId: job.id,
      chunks: [embedded(1, 0, "新一块")], embeddingModel: "m", embeddingVersion: "v" }, crypto);
    const rows = await admin.query<{ chunk_index: number }>("SELECT chunk_index FROM eap.document_chunks WHERE document_id = $1", [id]);
    expect(rows.rows).toEqual([{ chunk_index: 0 }]);
  });

  it("缺失 ACL 或他人所属时拒绝写入，不落任何块", async () => {
    for (const id of [await document(false), await document(true, "other")]) {
      const job = await admin.query<{ id: string }>(`INSERT INTO eap.document_parse_jobs (id,document_id,parser_version)
        VALUES ($1,$2,'test') RETURNING id`, [randomUUID(), id]);
      expect(await (await repository()).replaceChunks({ documentId: id, jobId: job.rows[0].id,
        chunks: [embedded(1, 0, "越权")], embeddingModel: "m", embeddingVersion: "v" }, crypto)).toBe(false);
      const count = await admin.query<{ n: number }>("SELECT count(*)::int AS n FROM eap.document_chunks WHERE document_id = $1", [id]);
      expect(count.rows[0].n).toBe(0);
    }
  });

  it("结构性非法输入被拒绝：块序不连续、页码越界、空文本、有嵌入缺模型", async () => {
    const id = await document();
    const job = await new PgParsing(app).enqueue(id);
    const repo = await repository();
    const base = { documentId: id, jobId: job.id, embeddingModel: "m", embeddingVersion: "v" };
    for (const chunks of [
      [embedded(1, 1, "跳号")],
      [{ pageNumber: 0, chunkIndex: 0, text: "页码", embedding: null }],
      [{ pageNumber: 1, chunkIndex: 0, text: "", embedding: null }],
      [embedded(1, 0, "缺模型")],
    ]) {
      const batch = { ...base, chunks, embeddingModel: chunks[0].text === "缺模型" ? null : "m" };
      await expect(repo.replaceChunks(batch, crypto)).rejects.toMatchObject({ code: "database_failed" });
    }
    expect((await admin.query<{ n: number }>("SELECT count(*)::int AS n FROM eap.document_chunks WHERE document_id = $1", [id])).rows[0].n).toBe(0);
  });

  it("应用账号可插入删除但不可更新分块", async () => {
    const id = await document();
    const job = await new PgParsing(app).enqueue(id);
    await (await repository()).replaceChunks({ documentId: id, jobId: job.id,
      chunks: [embedded(1, 0, "正文")], embeddingModel: "m", embeddingVersion: "v" }, crypto);
    await expect(app.query("UPDATE eap.document_chunks SET char_count = 0 WHERE document_id = $1", [id]))
      .rejects.toMatchObject({ code: "42501" });
  });

  it("删除文档联动清除分块", async () => {
    const id = await document();
    const job = await new PgParsing(app).enqueue(id);
    await (await repository()).replaceChunks({ documentId: id, jobId: job.id,
      chunks: [embedded(1, 0, "将被清理"), embedded(1, 1, "第二块")], embeddingModel: "m", embeddingVersion: "v" }, crypto);
    await new PgDocuments(app).markDeleted(id);
    expect((await admin.query<{ n: number }>("SELECT count(*)::int AS n FROM eap.document_chunks WHERE document_id = $1", [id])).rows[0].n).toBe(0);
    expect((await admin.query<{ status: string }>("SELECT status FROM eap.documents WHERE id = $1", [id])).rows[0].status).toBe("deleted");
  });
});
