import { randomBytes, randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";

const modulePath = "./crypto";
describe("逐页正文认证加密", () => {
  it("解密还原 UTF-8 正文，每次加密产生不同密文", async () => {
    const { PageCrypto } = await import(modulePath);
    const crypto = new PageCrypto(randomBytes(32).toString("hex"));
    const context = { documentId: randomUUID(), jobId: randomUUID(), pageNumber: 1 };
    const text = "差旅费用标准：人民币 100 元。\n审批流程";
    const first = crypto.encrypt(text, context);
    expect(first.includes(Buffer.from(text))).toBe(false);
    expect(crypto.decrypt(first, context)).toBe(text);
    expect(crypto.encrypt(text, context)).not.toEqual(first);
  });
  it("拒绝篡改、错误密钥及换页密文", async () => {
    const { PageCrypto } = await import(modulePath);
    const crypto = new PageCrypto(randomBytes(32).toString("hex"));
    const context = { documentId: randomUUID(), jobId: randomUUID(), pageNumber: 1 };
    const ciphertext = crypto.encrypt("private text", context);
    expect(() => crypto.decrypt(ciphertext, { ...context, pageNumber: 2 })).toThrow();
    expect(() => crypto.decrypt(ciphertext, { ...context, documentId: randomUUID() })).toThrow();
    expect(() => new PageCrypto(randomBytes(32).toString("hex")).decrypt(ciphertext, context)).toThrow();
    ciphertext[ciphertext.length - 1] ^= 1;
    expect(() => crypto.decrypt(ciphertext, context)).toThrow();
  });
});
