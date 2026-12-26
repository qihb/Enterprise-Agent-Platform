import { createCipheriv, createDecipheriv, hkdfSync, randomBytes } from "node:crypto";
import { DocumentError } from "../documents/errors";

// 聊天密文上下文：AAD 绑定「用户 + 会话 + 行主键」，同一段明文换归属或换行都无法解密。
export type ChatContext = { userKey: string; sessionId: string; id: string };

// 会话标题、聊天正文与滚动摘要统一复用 DOCUMENT_ENCRYPTION_KEY；
// 独立派生密钥与 AAD 域（版本号 1），与分块密文（版本号 2）互不可用。
export class ChatCrypto {
  private readonly key: Buffer;
  constructor(masterKey: string) {
    if (!/^[a-f0-9]{64}$/i.test(masterKey)) throw new DocumentError("not_configured");
    this.key = Buffer.from(hkdfSync("sha256", Buffer.from(masterKey, "hex"),
      Buffer.from("eap-chat-v1"), Buffer.from("chat-text"), 32));
  }
  private aad(context: ChatContext) {
    return Buffer.from(JSON.stringify([1, context.userKey, context.sessionId, context.id]));
  }
  encrypt(text: string, context: ChatContext): Buffer {
    const iv = randomBytes(12);
    const cipher = createCipheriv("aes-256-gcm", this.key, iv);
    cipher.setAAD(this.aad(context));
    const body = Buffer.concat([cipher.update(text, "utf8"), cipher.final()]);
    return Buffer.concat([iv, cipher.getAuthTag(), body]);
  }
  decrypt(data: Buffer, context: ChatContext): string {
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
