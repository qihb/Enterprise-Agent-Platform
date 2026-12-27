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
const embedded = (blockIndex: number, chunkIndex: number, text: string) => ({ blockIndex, chunkIndex, text, embedding: vector(chunkIndex) });
// 召回需要块表（document_blocks）提供定位符；生产由解析阶段先写块、索引阶段再写分块，测试需补齐对应块行。
async function addBlocks(documentId: string, jobId: string, indices: number[]) {
  for (const blockIndex of indices) {
    await admin.query(`INSERT INTO eap.document_blocks
      (document_id,job_id,block_index,locator_type,locator_label,text_ciphertext,text_length,extraction_status)
      VALUES ($1,$2,$3,'page',NULL,$4,1,'text')`, [documentId, jobId, blockIndex, randomBytes(32)]);
  }
}

describe.skipIf(urls.some((url) => !url))("真实分块落库（仅专用测试库）", () => {
  beforeAll(async () => {
    for (const url of urls) if (new URL(databaseUrl(url)).pathname !== "/eap_v1_test") throw new Error("仅允许测试库");
    const { Pool } = createRequire(import.meta.url)("pg");
    admin = new Pool({ connectionString: urls[0], max: 1 });
    app = new Pool({ connectionString: urls[1], max: 3, statement_timeout: 5000 });
  });
  afterEach(async () => {
    // 跨库问答审计没有关联文档，无法按 id 归并清理，单独回收问答事件。
    await admin.query("DELETE FROM eap.audit_events WHERE event_type = 'document.queried'");
    const owned = ids.splice(0);
    if (!owned.length) return;
    await admin.query("DELETE FROM eap.document_chunks WHERE document_id = ANY($1::uuid[])", [owned]);
    await admin.query("DELETE FROM eap.document_blocks WHERE document_id = ANY($1::uuid[])", [owned]);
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
    const rows = await admin.query<{ chunk_index: number; text_cipher: Buffer; search_text: string; char_count: number; dim: number; model: string; version: string; block_index: number }>(
      `SELECT chunk_index, text_cipher, search_text, char_count, vector_dims(embedding) AS dim,
        embedding_model AS model, embedding_version AS version, block_index
       FROM eap.document_chunks WHERE document_id = $1 ORDER BY chunk_index`, [id]);
    expect(rows.rows).toHaveLength(2);
    expect(rows.rows.map((row) => row.chunk_index)).toEqual([0, 1]);
    expect(rows.rows.map((row) => row.block_index)).toEqual([1, 1]);
    expect(rows.rows[0]).toMatchObject({ search_text: "第一块正文", char_count: 5, dim: 512,
      model: "Xenova/bge-small-zh-v1.5", version: "local-cls-normalized-v1" });
    expect(rows.rows[0].text_cipher.includes(Buffer.from("第一块正文"))).toBe(false);
    expect(crypto.decrypt(rows.rows[1].text_cipher, { documentId: id, jobId: job.id, blockIndex: 1, chunkIndex: 1 })).toBe("第二块正文");
  });

  it("无嵌入时三列留空，关键词检索仍可用", async () => {
    const id = await document();
    const job = await new PgParsing(app).enqueue(id);
    await (await repository()).replaceChunks({
      documentId: id, jobId: job.id,
      chunks: [{ blockIndex: 2, chunkIndex: 0, text: "仅关键词可召回", embedding: null }],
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

  it("结构性非法输入被拒绝：块序不连续、块序越界、空文本、有嵌入缺模型", async () => {
    const id = await document();
    const job = await new PgParsing(app).enqueue(id);
    const repo = await repository();
    const base = { documentId: id, jobId: job.id, embeddingModel: "m", embeddingVersion: "v" };
    for (const chunks of [
      [embedded(1, 1, "跳号")],
      [{ blockIndex: 0, chunkIndex: 0, text: "块序", embedding: null }],
      [{ blockIndex: 1, chunkIndex: 0, text: "", embedding: null }],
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

  it("关键词路只召回有权查看的资料，并按相似度返回候选", async () => {
    const visible = await document();
    const hidden = await document(false);
    const token = randomUUID().slice(0, 8);
    const text = `${token} 苹果 香蕉`;
    // 有权查看的资料走应用写入路径；无权查看的资料由管理员直接写入等价分块，验证 ACL 仍将其排除。
    const job = await new PgParsing(app).enqueue(visible);
    await (await repository()).replaceChunks({ documentId: visible, jobId: job.id,
      chunks: [{ blockIndex: 1, chunkIndex: 0, text, embedding: null }],
      embeddingModel: null, embeddingVersion: null }, crypto);
    const hiddenJob = await admin.query<{ id: string }>(`INSERT INTO eap.document_parse_jobs (id,document_id,parser_version)
      VALUES ($1,$2,'test') RETURNING id`, [randomUUID(), hidden]);
    await admin.query(`INSERT INTO eap.document_chunks
      (document_id,job_id,block_index,chunk_index,text_cipher,search_text,char_count) VALUES ($1,$2,1,0,$3,$4,$5)`,
    [hidden, hiddenJob.rows[0].id, crypto.encrypt(text, { documentId: hidden, jobId: hiddenJob.rows[0].id, blockIndex: 1, chunkIndex: 0 }), text, [...text].length]);
    await addBlocks(visible, job.id, [1]);
    await addBlocks(hidden, hiddenJob.rows[0].id, [1]);
    const hits = await (await repository()).keywordHits({ query: token, limit: 10 });
    expect(hits.map((hit: { documentId: string }) => hit.documentId)).toEqual([visible]);
    expect(hits[0]).toMatchObject({ blockIndex: 1, chunkIndex: 0, filename: "qa-test.pdf" });
    expect(hits[0].similarity).toBeGreaterThan(0);
    expect(hits[0].textCipher).toBeInstanceOf(Buffer);
  });

  it("向量路按距离排序，无嵌入分块被排除", async () => {
    const id = await document();
    const job = await new PgParsing(app).enqueue(id);
    await (await repository()).replaceChunks({ documentId: id, jobId: job.id,
      chunks: [embedded(1, 0, "近邻"), { blockIndex: 1, chunkIndex: 1, text: "关键词块", embedding: null }, embedded(1, 2, "远邻")],
      embeddingModel: "m", embeddingVersion: "v" }, crypto);
    await addBlocks(id, job.id, [1]);
    const hits = await (await repository()).vectorHits({ embedding: vector(0), limit: 10, documentId: id });
    expect(hits.map((hit: { chunkIndex: number }) => hit.chunkIndex)).toEqual([0, 2]);
    expect(hits[0].distance).toBeLessThan(hits[1].distance);
  });

  it("限定 documentId 时只在该文档内召回", async () => {
    const a = await document();
    const b = await document();
    const token = randomUUID().slice(0, 8);
    for (const id of [a, b]) {
      const job = await new PgParsing(app).enqueue(id);
      await (await repository()).replaceChunks({ documentId: id, jobId: job.id,
        chunks: [{ blockIndex: 1, chunkIndex: 0, text: `${token} 共享关键词`, embedding: null }],
        embeddingModel: null, embeddingVersion: null }, crypto);
      await addBlocks(id, job.id, [1]);
    }
    const hits = await (await repository()).keywordHits({ query: token, limit: 10, documentId: a });
    expect(hits.map((hit: { documentId: string }) => hit.documentId)).toEqual([a]);
  });

  it("拒绝越界的候选数量与非有限向量", async () => {
    const repo = await repository();
    await expect(repo.keywordHits({ query: "x", limit: 0 })).rejects.toMatchObject({ code: "database_failed" });
    await expect(repo.keywordHits({ query: "x", limit: 101 })).rejects.toMatchObject({ code: "database_failed" });
    await expect(repo.vectorHits({ embedding: [Number.NaN], limit: 5 })).rejects.toMatchObject({ code: "database_failed" });
    await expect(repo.vectorHits({ embedding: [0.1], limit: 101 })).rejects.toMatchObject({ code: "database_failed" });
  });

  it("可见性确认只认本机身份有权查看的资料", async () => {
    const visible = await document();
    const hidden = await document(false);
    const repo = await repository();
    expect(await repo.canRead(visible)).toBe(true);
    expect(await repo.canRead(hidden)).toBe(false);
    expect(await repo.canRead(randomUUID())).toBe(false);
  });

  it("问答审计只记录事件、范围、命中的能力与成本计数，可重复写入且支持跨库（无文档），不含正文列", async () => {
    const id = await document();
    const repo = await repository();
    await repo.recordQuery(id, "qa.answer", { modelCalls: 1, toolCalls: 0, citations: 2 });
    await repo.recordQuery(id, "documents.list", null);
    await repo.recordQuery(null, "documents.list", null);
    const rows = await admin.query<{ document_id: string | null; actor_id: string; capability: string; metrics: unknown }>(
      "SELECT document_id, actor_id, capability, metrics FROM eap.audit_events WHERE event_type = 'document.queried'");
    expect(rows.rows.filter((row) => row.document_id === id)).toHaveLength(2);
    expect(rows.rows.some((row) => row.document_id === null)).toBe(true);
    expect(rows.rows.every((row) => row.actor_id === "local-demo")).toBe(true);
    expect(rows.rows.map((row) => row.capability).sort()).toEqual(["documents.list", "documents.list", "qa.answer"]);
    expect(rows.rows.map((row) => row.metrics).filter(Boolean))
      .toEqual([{ modelCalls: 1, toolCalls: 0, citations: 2 }]);
    const columns = await admin.query<{ column_name: string }>(
      `SELECT column_name FROM information_schema.columns
        WHERE table_schema = 'eap' AND table_name = 'audit_events' ORDER BY ordinal_position`);
    expect(columns.rows.map((row) => row.column_name))
      .toEqual(["id", "format_version", "event_type", "actor_id", "document_id", "created_at", "capability", "metrics"]);
  });
});
