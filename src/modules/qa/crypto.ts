import { createCipheriv, createDecipheriv, hkdfSync, randomBytes } from "node:crypto";
import { DocumentError } from "../documents/errors";

export type ChunkContext = { documentId: string; jobId: string; pageNumber: number; chunkIndex: number };

// 与整页密文同构，但使用独立派生密钥与 AAD 域，块级密文无法跨文档/页/块位置复用。
export class ChunkCrypto {
  private readonly key: Buffer;
  constructor(masterKey: string) {
    if (!/^[a-f0-9]{64}$/i.test(masterKey)) throw new DocumentError("not_configured");
    this.key = Buffer.from(hkdfSync("sha256", Buffer.from(masterKey, "hex"),
      Buffer.from("eap-chunk-v1"), Buffer.from("document-chunk-text"), 32));
  }
  private aad(context: ChunkContext) {
    return Buffer.from(JSON.stringify([2, context.documentId, context.jobId, context.pageNumber, context.chunkIndex]));
  }
  encrypt(text: string, context: ChunkContext) {
    const iv = randomBytes(12);
    const cipher = createCipheriv("aes-256-gcm", this.key, iv);
    cipher.setAAD(this.aad(context));
    const body = Buffer.concat([cipher.update(text, "utf8"), cipher.final()]);
    return Buffer.concat([iv, cipher.getAuthTag(), body]);
  }
  decrypt(data: Buffer, context: ChunkContext) {
    try {
      if (data.length < 28 || data.length > 1048604) throw new Error();
      const cipher = createDecipheriv("aes-256-gcm", this.key, data.subarray(0, 12));
      cipher.setAAD(this.aad(context));
      cipher.setAuthTag(data.subarray(12, 28));
      return Buffer.concat([cipher.update(data.subarray(28)), cipher.final()]).toString("utf8");
    } catch {
      throw new DocumentError("storage_failed");
    }
  }
}
