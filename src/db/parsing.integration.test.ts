import { randomBytes, randomUUID } from "node:crypto";
import { createRequire } from "node:module";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { databaseUrl } from "./config";
import type { SqlPool } from "./repository";
import { PgDocuments } from "./repository";
import { PageCrypto } from "../modules/parsing/crypto";
import { LocalStorage } from "../adapters/storage/local";
import { samplePdf } from "../adapters/parsing/fixture";

type Pool = SqlPool & { query<T = Record<string, unknown>>(sql: string, args?: unknown[]): Promise<{ rows: T[] }>; end(): Promise<void> };
const urls = [process.env.EAP_TEST_MIGRATION_URL, process.env.EAP_TEST_APP_URL];
let admin: Pool;
let app: Pool;
const ids: string[] = [];
const modulePath = "./parsing-repository";
async function document(acl = true, owner = "local-demo") {
  const id = randomUUID();
  ids.push(id);
  await admin.query(`INSERT INTO eap.documents (id,owner_id,filename,storage_key,size_bytes,content_hash)
    VALUES ($1,$2,'parse-test.pdf',$3,100,$4)`, [id, owner, `${id}.pdf.enc`, randomBytes(32).toString("hex")]);
  if (acl) await admin.query("INSERT INTO eap.document_acl VALUES ($1,'local-demo',true)", [id]);
  return id;
}
async function repository() {
  const { PgParsing } = await import(modulePath);
  return new PgParsing(app);
}
const page = { blockIndex: 1, locatorType: "page" as const, locatorLabel: null, text: "Hello EAP", extractionStatus: "text" as const };
const crypto = new PageCrypto(randomBytes(32).toString("hex"));
describe.skipIf(urls.some((url) => !url))("真实逐页解析落库（仅专用测试库）", () => {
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
    await admin.query("DELETE FROM eap.document_blocks WHERE document_id = ANY($1::uuid[])", [owned]);
    await admin.query("DELETE FROM eap.document_parse_jobs WHERE document_id = ANY($1::uuid[])", [owned]);
    await admin.query("DELETE FROM eap.audit_events WHERE document_id = ANY($1::uuid[])", [owned]);
    await admin.query("DELETE FROM eap.document_acl WHERE document_id = ANY($1::uuid[])", [owned]);
    await admin.query("DELETE FROM eap.documents WHERE id = ANY($1::uuid[])", [owned]);
  });
  afterAll(async () => { await app?.end(); await admin?.end(); });
  it("新增解析表已创建，旧迁移仍在", async () => {
    const result = await admin.query(`SELECT to_regclass('eap.document_blocks')::text AS blocks,
      to_regclass('eap.document_parse_jobs')::text AS jobs`);
    expect(result.rows[0]).toEqual({ blocks: "eap.document_blocks", jobs: "eap.document_parse_jobs" });
  });
  it("重复触发复用任务，页结果加密且重建服务后可读", async () => {
    const id = await document();
    const repo = await repository();
    const jobs = await Promise.all([repo.enqueue(id), repo.enqueue(id)]);
    expect(jobs[0].id).toBe(jobs[1].id);
    const claim = await repo.claim();
    expect(claim.documentId).toBe(id);
    expect(await repo.publish(claim, [page], crypto)).toBe(true);
    const stored = await (await repository()).block(id, 1);
    expect(crypto.decrypt(stored.textCiphertext, { documentId: id, jobId: stored.jobId, blockIndex: 1 })).toBe(page.text);
    expect(stored.textCiphertext.includes(Buffer.from(page.text))).toBe(false);
    expect((await repo.enqueue(id)).id).toBe(jobs[0].id);
    expect(await repo.claim()).toBeNull();
  });
  it("拒绝缺失 ACL 和其他所属人，读取状态和页面不泄漏", async () => {
    const repo = await repository();
    for (const id of [await document(false), await document(true, "other")]) {
      await expect(repo.enqueue(id)).rejects.toMatchObject({ code: "not_found" });
      await expect(repo.status(id)).rejects.toMatchObject({ code: "not_found" });
      await expect(repo.block(id, 1)).rejects.toMatchObject({ code: "not_found" });
    }
  });
  it("租约过期重新领取，旧执行令牌不能发布或标记新任务失败", async () => {
    const id = await document();
    const repo = await repository();
    await repo.enqueue(id);
    const old = await repo.claim();
    await admin.query("UPDATE eap.document_parse_jobs SET lease_until = now() - interval '1 second' WHERE id = $1", [old.id]);
    const fresh = await repo.claim();
    expect(fresh.token).not.toBe(old.token);
    expect(await repo.publish(old, [page], crypto)).toBe(false);
    expect(await repo.fail(old, "timeout")).toBe(false);
    expect(await repo.publish(fresh, [page], crypto)).toBe(true);
  });
  it("失败后可手动重试，任务状态与原文件状态分离", async () => {
    const id = await document();
    const repo = await repository();
    await repo.enqueue(id);
    const claim = await repo.claim();
    await repo.fail(claim, "invalid_pdf");
    expect(await repo.status(id)).toMatchObject({ status: "failed", errorCode: "invalid_pdf" });
    expect((await new PgDocuments(app).find(id))?.status).toBe("stored");
    expect((await repo.enqueue(id)).status).toBe("queued");
    expect((await repo.claim()).attempts).toBe(2);
  });
  it("发布中 SQL 失败整组回滚，没有半份正文", async () => {
    const id = await document();
    const repo = await repository();
    await repo.enqueue(id);
    const claim = await repo.claim();
    await expect(repo.publish(claim, [page, page], crypto)).rejects.toMatchObject({ code: "database_failed" });
    const count = await admin.query("SELECT count(*)::int AS n FROM eap.document_blocks WHERE document_id = $1", [id]);
    expect(count.rows[0].n).toBe(0);
    expect(await repo.status(id)).toMatchObject({ status: "running" });
  });
  it("解析中删除取消任务，过期结果不能写回", async () => {
    const id = await document();
    const repo = await repository();
    await repo.enqueue(id);
    const claim = await repo.claim();
    await new PgDocuments(app).markDeleted(id);
    expect(await repo.publish(claim, [page], crypto)).toBe(false);
    const jobs = await admin.query("SELECT status FROM eap.document_parse_jobs WHERE document_id = $1", [id]);
    expect(jobs.rows[0].status).toBe("cancelled");
    await expect(repo.block(id, 1)).rejects.toMatchObject({ code: "not_found" });
  });
  it("成功后删除清理派生页面，保留元数据和审计", async () => {
    const id = await document();
    const repo = await repository();
    await repo.enqueue(id);
    await repo.publish(await repo.claim(), [page], crypto);
    await new PgDocuments(app).markDeleted(id);
    expect((await admin.query("SELECT count(*)::int AS n FROM eap.document_blocks WHERE document_id=$1", [id])).rows[0].n).toBe(0);
    expect((await admin.query("SELECT status FROM eap.documents WHERE id=$1", [id])).rows[0].status).toBe("deleted");
  });
  it("约束拒绝换文档、非法块序和错误密文长度", async () => {
    const id = await document();
    const other = await document();
    const job = await (await repository()).enqueue(id);
    for (const args of [[other, job.id, 1, Buffer.alloc(30)], [id, job.id, 0, Buffer.alloc(30)], [id, job.id, 1, Buffer.alloc(2)]]) {
      await expect(admin.query(`INSERT INTO eap.document_blocks
        (document_id,job_id,block_index,locator_type,locator_label,text_ciphertext,text_length,extraction_status)
        VALUES ($1,$2,$3,'page',NULL,$4,2,'text')`, args)).rejects.toBeTruthy();
    }
  });
  it("原文档所有者 ACL 撤销后不可发布，密文正文不对应用开放更新", async () => {
    const id = await document();
    const repo = await repository();
    await repo.enqueue(id);
    const claim = await repo.claim();
    await admin.query("UPDATE eap.document_acl SET can_read=false WHERE document_id=$1", [id]);
    expect(await repo.publish(claim, [page], crypto)).toBe(false);
    await expect(app.query("UPDATE eap.document_blocks SET text_length=0 WHERE document_id=$1", [id])).rejects.toMatchObject({ code: "42501" });
  });
  it("真实后台入口从加密文件解析并落库，重启入口不重复解析", async () => {
    const directory = await mkdtemp(join(tmpdir(), "eap-parse-worker-"));
    const key = randomBytes(32).toString("hex");
    try {
      const storage = new LocalStorage(directory, key);
      const saved = await storage.save(new Response(samplePdf()).body, "pdf");
      ids.push(saved.id);
      await new PgDocuments(app).create({ ...saved, filename: "worker.pdf", ownerId: "local-demo" });
      const repo = await repository();
      await repo.enqueue(saved.id);
      const args = ["--experimental-transform-types", "--disable-warning=ExperimentalWarning", "src/modules/parsing/worker.mjs", "--once"];
      const options = { env: { ...process.env, DATABASE_URL: urls[1]!,
        DOCUMENT_STORAGE_DIR: directory, DOCUMENT_ENCRYPTION_KEY: key }, timeout: 10000 };
      const result = await promisify(execFile)(process.execPath, args, options);
      expect(result.stdout).toContain("解析任务完成");
      expect(result.stdout).not.toContain(key);
      const first = await repo.status(saved.id);
      expect(first).toMatchObject({ status: "succeeded", pageCount: 2, attempts: 1 });
      const page = await repo.block(saved.id, 1);
      expect(new PageCrypto(key).decrypt(page.textCiphertext, { documentId: saved.id, jobId: page.jobId, blockIndex: 1 })).toBe("Hello EAP\nLine two");
      await promisify(execFile)(process.execPath, args, options);
      expect(await repo.status(saved.id)).toEqual(first);
    } finally { await rm(directory, { recursive: true, force: true }); }
  }, 15000);
});
