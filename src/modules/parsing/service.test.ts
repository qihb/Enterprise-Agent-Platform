import { randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import { PageCrypto } from "./crypto";
import { DocumentError } from "../documents/errors";
const modulePath = "./service";
describe("解析服务输入与解密边界", () => {
  it("无效文档 ID、块序号不会进入仓储", async () => {
    const { ParsingService } = await import(modulePath);
    const service = new ParsingService({} as never, new PageCrypto("a".repeat(64)));
    await expect(service.enqueue("../secret")).rejects.toMatchObject({ code: "not_found" });
    await expect(service.block(randomUUID(), 0)).rejects.toMatchObject({ code: "not_found" });
    await expect(service.block(randomUUID(), 5001)).rejects.toMatchObject({ code: "not_found" });
  });
  it("按认证上下文解密，输出不包含密文与存储定位", async () => {
    const { ParsingService } = await import(modulePath);
    const crypto = new PageCrypto("a".repeat(64));
    const documentId = randomUUID();
    const jobId = randomUUID();
    const row = { documentId, jobId, blockIndex: 1, locatorType: "page", locatorLabel: null, textLength: 5, extractionStatus: "text",
      textCiphertext: crypto.encrypt("hello", { documentId, jobId, blockIndex: 1 }) };
    const repo = { block: async () => row, status: async () => ({ id: jobId }) };
    const service = new ParsingService(repo as never, crypto);
    expect(await service.block(documentId, 1)).toEqual({ jobId, blockIndex: 1, locatorType: "page", locatorLabel: null, text: "hello", textLength: 5, extractionStatus: "text" });
    row.textCiphertext[0] ^= 1;
    await expect(service.block(documentId, 1)).rejects.toBeInstanceOf(DocumentError);
  });
  it("解密后再次核对权限和当前任务，不返回已删除或旧结果", async () => {
    const { ParsingService } = await import(modulePath);
    const crypto = new PageCrypto("a".repeat(64));
    const documentId = randomUUID(), jobId = randomUUID();
    const row = { documentId, jobId, blockIndex: 1, locatorType: "page", locatorLabel: null, textLength: 5, extractionStatus: "text",
      textCiphertext: crypto.encrypt("hello", { documentId, jobId, blockIndex: 1 }) };
    const service = new ParsingService({ block: async () => row, status: async () => null } as never, crypto);
    await expect(service.block(documentId, 1)).rejects.toMatchObject({ code: "not_found" });
  });
});
