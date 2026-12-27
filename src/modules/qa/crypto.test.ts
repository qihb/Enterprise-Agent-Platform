import { randomBytes } from "node:crypto";
import { describe, expect, it } from "vitest";

const modulePath = "./crypto";
const context = { documentId: "11111111-1111-4111-8111-111111111111", jobId: "22222222-2222-4222-8222-222222222222", blockIndex: 1, chunkIndex: 0 };
const key = randomBytes(32).toString("hex");

describe("分块正文加密", () => {
  it("同一上下文内可解密原文，密文不含明文", async () => {
    const { ChunkCrypto } = await import(modulePath);
    const crypto = new ChunkCrypto(key);
    const text = "资料问答的第一段正文。";
    const cipher = crypto.encrypt(text, context);
    expect(crypto.decrypt(cipher, context)).toBe(text);
    expect(cipher.includes(Buffer.from(text))).toBe(false);
  });

  it("密钥非法时明确拒绝", async () => {
    const { ChunkCrypto } = await import(modulePath);
    expect(() => new ChunkCrypto("short")).toThrowError();
  });

  it.each([
    ["文档", { ...context, documentId: "33333333-3333-4333-8333-333333333333" }],
    ["任务", { ...context, jobId: "44444444-4444-4444-8444-444444444444" }],
    ["块序", { ...context, blockIndex: 2 }],
    ["分块序", { ...context, chunkIndex: 1 }],
  ])("AAD 绑定上下文，错配 %s 无法解密", async (_name, mismatched) => {
    const { ChunkCrypto } = await import(modulePath);
    const chunkCrypto = new ChunkCrypto(key);
    const cipher = chunkCrypto.encrypt("正文", context);
    expect(() => chunkCrypto.decrypt(cipher, mismatched)).toThrowError();
  });

  it("换密钥后无法解密", async () => {
    const { ChunkCrypto } = await import(modulePath);
    const cipher = new ChunkCrypto(key).encrypt("正文", context);
    expect(() => new ChunkCrypto(randomBytes(32).toString("hex")).decrypt(cipher, context)).toThrowError();
  });

  it("密文长度少于 28 字节视为损坏", async () => {
    const { ChunkCrypto } = await import(modulePath);
    expect(() => new ChunkCrypto(key).decrypt(Buffer.alloc(10), context)).toThrowError();
  });
});
