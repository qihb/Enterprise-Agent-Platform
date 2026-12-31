import { createCipheriv, createDecipheriv, hkdfSync, randomBytes } from "node:crypto";
import { DocumentError } from "../documents/errors";

// 业务服务访问凭证（如 Apifox Bearer 令牌）的加密存储。
// 与文档加密同构：AES-256-GCM + HKDF 子密钥；但使用独立派生域与独立主密钥，
// 与文档密文互不复用（凭证解不开文档、文档解不开凭证），AAD 绑定固定域标识。
// 口径：密钥只存服务端；接口 / 页面只回显提示（Bearer ****末 4 位），永不回显明文。

// 明文凭证的长度上限（字符）：容纳常见 Bearer / PAT 令牌，同时避免超长正文入库。
export const CREDENTIAL_MAX = 2000;
// 回显提示的长度上限（字符）。
export const CREDENTIAL_HINT_MAX = 200;
// 密文最短长度：12 字节 IV + 16 字节 GCM 认证标签 + 至少 1 字节正文。
const CREDENTIAL_CIPHER_MIN = 28;
const CREDENTIAL_CIPHER_MAX = 4096;

export class CredentialCrypto {
  private readonly key: Buffer;

  constructor(masterKey: string) {
    if (!/^[a-f0-9]{64}$/i.test(masterKey)) throw new DocumentError("not_configured");
    this.key = Buffer.from(hkdfSync("sha256", Buffer.from(masterKey, "hex"),
      Buffer.from("eap-business-credential-v1"), Buffer.from("business-service-credential"), 32));
  }

  private aad(): Buffer {
    return Buffer.from(JSON.stringify(["business-credential", 1]));
  }

  // 密文布局：iv(12) || authTag(16) || body，与迁移 CHECK 的长度区间自洽。
  encrypt(token: string): Buffer {
    const iv = randomBytes(12);
    const cipher = createCipheriv("aes-256-gcm", this.key, iv);
    cipher.setAAD(this.aad());
    const body = Buffer.concat([cipher.update(token, "utf8"), cipher.final()]);
    return Buffer.concat([iv, cipher.getAuthTag(), body]);
  }

  // 解密失败（密钥不符、密文被改、长度越界）一律收敛为错误，不泄漏底层原因。
  decrypt(data: Buffer): string {
    try {
      if (data.length < CREDENTIAL_CIPHER_MIN || data.length > CREDENTIAL_CIPHER_MAX) throw new Error();
      const decipher = createDecipheriv("aes-256-gcm", this.key, data.subarray(0, 12));
      decipher.setAAD(this.aad());
      decipher.setAuthTag(data.subarray(12, 28));
      return Buffer.concat([decipher.update(data.subarray(28)), decipher.final()]).toString("utf8");
    } catch {
      throw new DocumentError("storage_failed");
    }
  }
}

// 回显提示：只暴露方案与末 4 位（明文不入库、不回显）。
export function credentialHint(token: string): string {
  return `Bearer ****${token.slice(-4)}`;
}
