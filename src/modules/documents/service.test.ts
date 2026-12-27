import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

const directories: string[] = [];
const pdf = Buffer.from("%PDF-1.7\nNon-sensitive test\n%%EOF\n");
const servicePath = "./service";
const storagePath = "../../adapters/storage/local";

afterEach(async () => {
  await Promise.all(directories.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

async function setup() {
  const directory = await mkdtemp(join(tmpdir(), "eap-service-"));
  directories.push(directory);
  const { LocalStorage } = await import(storagePath);
  const { DocumentService } = await import(servicePath);
  const store = new LocalStorage(directory, "ab".repeat(32));
  const records: Record<string, unknown>[] = [];
  // Only the database boundary is replaced: filesystem and service logic are real.
  const repository = {
    async create(record: Record<string, unknown>) {
      const old = records.find((item) => item.contentHash === record.contentHash);
      if (old) return { document: old, duplicate: true };
      const saved = { ...record, createdAt: new Date().toISOString(), status: "stored", cleanupPending: false };
      records.push(saved);
      return { document: saved, duplicate: false };
    },
    async list() { return records; },
    async find(id: string) { return records.find((item) => item.id === id && item.status !== "deleted") ?? null; },
    async setDocumentType(id: string, documentType: string) {
      const item = records.find((record) => record.id === id && record.status !== "deleted");
      if (!item) return null;
      item.documentType = documentType;
      return item;
    },
    async setExternalAllowed(id: string, externalAllowed: boolean) {
      const item = records.find((record) => record.id === id && record.status !== "deleted");
      if (!item) return null;
      item.externalAllowed = externalAllowed;
      return item;
    },
    async markDeleted(id: string) {
      const item = records.find((record) => record.id === id);
      if (!item) return null;
      item.status = "deleted";
      item.cleanupPending = true;
      return item;
    },
    async finishCleanup(id: string) {
      const item = records.find((record) => record.id === id);
      if (item) item.cleanupPending = false;
    },
  };
  return { directory, records, repository, store, service: new DocumentService(repository, store) };
}

describe("资料功能（数据库替身，不算真实入库验证）", () => {
  it("上传结果只包含页面字段，不泄漏存储路径和所有者", async () => {
    const { service } = await setup();
    const result = await service.upload("资料.pdf", "pdf", new Response(pdf).body);
    expect(result.document.filename).toBe("资料.pdf");
    expect(result.document.status).toBe("stored");
    expect(result.document).not.toHaveProperty("storageKey");
    expect(result.document).not.toHaveProperty("ownerId");
    expect(result.duplicate).toBe(false);
  });
  it("列表带上解析状态与进度：无任务为尚未解析，有任务时透传且不泄漏存储字段", async () => {
    const { service, records } = await setup();
    await service.upload("资料.pdf", "pdf", new Response(pdf).body);
    const [listed] = await service.list();
    expect(listed).toMatchObject({ filename: "资料.pdf", status: "stored", parseStatus: null, parseProgress: 0, parseTotal: 0, parseError: null });
    expect(listed).not.toHaveProperty("storageKey");
    expect(listed).not.toHaveProperty("ownerId");
    records[0].parseStatus = "succeeded";
    records[0].parseProgress = 5;
    records[0].parseTotal = 5;
    expect((await service.list())[0]).toMatchObject({ parseStatus: "succeeded", parseProgress: 5, parseTotal: 5 });
    records[0].parseStatus = "failed";
    records[0].parseError = "limit_exceeded";
    expect((await service.list())[0]).toMatchObject({ parseStatus: "failed", parseError: "limit_exceeded" });
  });
  it("重复上传返回同一资料，并清理多余文件", async () => {
    const { service, directory } = await setup();
    const first = await service.upload("one.pdf", "pdf", new Response(pdf).body);
    const second = await service.upload("two.pdf", "pdf", new Response(pdf).body);
    expect(second.document.id).toBe(first.document.id);
    expect(second.duplicate).toBe(true);
    expect(await readdir(directory)).toHaveLength(1);
  });
  it("数据库写入明确失败时清理未关联文件", async () => {
    const { service, repository, directory } = await setup();
    repository.create = async () => { throw new Error("database unavailable"); };
    await expect(service.upload("test.pdf", "pdf", new Response(pdf).body)).rejects.toThrow();
    expect(await readdir(directory)).toEqual([]);
  });
  it("COMMIT 不确定时保留文件供核对", async () => {
    const { service, repository, directory } = await setup();
    const { DocumentError } = await import("./errors");
    repository.create = async () => { throw new DocumentError("save_uncertain"); };
    await expect(service.upload("test.pdf", "pdf", new Response(pdf).body)).rejects.toMatchObject({ code: "save_uncertain" });
    expect(await readdir(directory)).toHaveLength(1);
  });
  it("去重副本清理失败仍返回已有文档并提示待清理", async () => {
    const { service, store } = await setup();
    const first = await service.upload("first.pdf", "pdf", new Response(pdf).body);
    store.remove = async () => { throw new Error("disk unavailable"); };
    await expect(service.upload("second.pdf", "pdf", new Response(pdf).body)).resolves.toMatchObject({
      document: { id: first.document.id, filename: "first.pdf" }, duplicate: true, duplicateCleanupPending: true,
    });
  });
  it("删除提交不确定时不得清理文件", async () => {
    const { service, repository, directory } = await setup();
    const { DocumentError } = await import("./errors");
    const saved = await service.upload("test.pdf", "pdf", new Response(pdf).body);
    repository.markDeleted = async () => { throw new DocumentError("save_uncertain"); };
    await expect(service.remove(saved.document.id)).rejects.toMatchObject({ code: "save_uncertain" });
    expect(await readdir(directory)).toHaveLength(1);
  });
  it("文件清理失败后保持停用状态且允许重试", async () => {
    const { service, store, records } = await setup();
    const saved = await service.upload("test.pdf", "pdf", new Response(pdf).body);
    const remove = store.remove.bind(store);
    store.remove = async () => { throw new Error("disk unavailable"); };
    await expect(service.remove(saved.document.id)).resolves.toEqual({ cleanupPending: true });
    expect(records[0]).toMatchObject({ status: "deleted", cleanupPending: true });
    await expect(service.file(saved.document.id)).rejects.toMatchObject({ code: "not_found" });
    store.remove = remove;
    await expect(service.remove(saved.document.id)).resolves.toEqual({ cleanupPending: false });
  });
  it("删除先停用记录，之后不能读取，清理可重试", async () => {
    const { service, records, directory } = await setup();
    const saved = await service.upload("test.pdf", "pdf", new Response(pdf).body);
    expect((await service.file(saved.document.id)).data).toEqual(pdf);
    await service.remove(saved.document.id);
    expect(records[0].status).toBe("deleted");
    await expect(service.file(saved.document.id)).rejects.toMatchObject({ code: "not_found" });
    expect(await readdir(directory)).toEqual([]);
    await expect(service.remove(saved.document.id)).resolves.toMatchObject({ cleanupPending: false });
  });
  it("不存在或无权限的资料不返回文件", async () => {
    const { service } = await setup();
    await expect(service.file("00000000-0000-4000-8000-000000000000"))
      .rejects.toMatchObject({ code: "not_found" });
  });
  it("有权读取的记录缺失加密文件时报告存储故障", async () => {
    const { service, store } = await setup();
    const saved = await service.upload("test.pdf", "pdf", new Response(pdf).body);
    const { DocumentError } = await import("./errors");
    store.read = async () => { throw new DocumentError("not_found"); };
    await expect(service.file(saved.document.id)).rejects.toMatchObject({ code: "storage_failed" });
  });
  it("人工修正资料类型：受控词表内可取，越权与非法取值都被拒绝", async () => {
    const { service } = await setup();
    const saved = await service.upload("制度.pdf", "pdf", new Response(pdf).body);
    await expect(service.setType(saved.document.id, "制度")).resolves.toMatchObject({ document: { documentType: "制度" } });
    await expect(service.setType(saved.document.id, "不存在的类型")).rejects.toMatchObject({ code: "invalid_type" });
    await expect(service.setType("not-a-uuid", "制度")).rejects.toMatchObject({ code: "not_found" });
    await expect(service.setType("00000000-0000-4000-8000-000000000000", "制度")).rejects.toMatchObject({ code: "not_found" });
  });
  it("独立外发开关：只切换外发许可、不改共享范围，非法取值与缺失资料都被拒绝", async () => {
    const { service, records } = await setup();
    const saved = await service.upload("简历.pdf", "pdf", new Response(pdf).body);
    await expect(service.setExternalAllowed(saved.document.id, true))
      .resolves.toMatchObject({ document: { externalAllowed: true, shareScope: "private" } });
    expect(records[0].shareScope).toBeUndefined();
    await expect(service.setExternalAllowed(saved.document.id, false))
      .resolves.toMatchObject({ document: { externalAllowed: false } });
    await expect(service.setExternalAllowed(saved.document.id, "yes")).rejects.toMatchObject({ code: "invalid_request" });
    await expect(service.setExternalAllowed("not-a-uuid", true)).rejects.toMatchObject({ code: "not_found" });
    await expect(service.setExternalAllowed("00000000-0000-4000-8000-000000000000", true))
      .rejects.toMatchObject({ code: "not_found" });
  });
});
