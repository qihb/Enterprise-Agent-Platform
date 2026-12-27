import { createCipheriv, createDecipheriv, hkdfSync, randomBytes } from "node:crypto";
import { DocumentError } from "../documents/errors";

// AAD 口径保持不变：PDF 块序号与页号同值，沿用原第 4 位数值，存量密文继续可解密。
export type PageContext = { documentId: string; jobId: string; blockIndex: number };

export class PageCrypto {
  private readonly key: Buffer;
  constructor(masterKey: string) {
    if (!/^[a-f0-9]{64}$/i.test(masterKey)) throw new DocumentError("not_configured");
    this.key = Buffer.from(hkdfSync("sha256", Buffer.from(masterKey, "hex"),
      Buffer.from("eap-page-v1"), Buffer.from("document-page-text"), 32));
  }
  private aad(context: PageContext) {
    return Buffer.from(JSON.stringify([1, context.documentId, context.jobId, context.blockIndex]));
  }
  encrypt(text: string, context: PageContext) {
    const iv = randomBytes(12);
    const cipher = createCipheriv("aes-256-gcm", this.key, iv);
    cipher.setAAD(this.aad(context));
    const body = Buffer.concat([cipher.update(text, "utf8"), cipher.final()]);
    return Buffer.concat([iv, cipher.getAuthTag(), body]);
  }
  decrypt(data: Buffer, context: PageContext) {
    try {
      if (data.length < 28 || data.length > 5 * 1024 * 1024 + 28) throw new Error();
      const cipher = createDecipheriv("aes-256-gcm", this.key, data.subarray(0, 12));
      cipher.setAAD(this.aad(context));
      cipher.setAuthTag(data.subarray(12, 28));
      return Buffer.concat([cipher.update(data.subarray(28)), cipher.final()]).toString("utf8");
    } catch {
      throw new DocumentError("storage_failed");
    }
  }
}
