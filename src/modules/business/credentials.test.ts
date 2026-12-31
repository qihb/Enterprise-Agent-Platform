import { describe, expect, it } from "vitest";
import { CREDENTIAL_MAX, CredentialCrypto, credentialHint } from "./credentials";

// 访问凭证加密：AES-256-GCM + HKDF 子密钥、独立派生域与主密钥。
// 口径：密钥只接受 64 位十六进制；解密失败一律收敛为错误，不泄漏底层原因；提示只含末 4 位。

const KEY = "ab".repeat(32);

describe("访问凭证加解密", () => {
  it("加密后可原样解密", () => {
    const crypto = new CredentialCrypto(KEY);
    const cipher = crypto.encrypt("afxp-secret-token-1234");
    expect(crypto.decrypt(cipher)).toBe("afxp-secret-token-1234");
  });

  it("密文不含明文，且每次加密结果不同（随机 IV）", () => {
    const crypto = new CredentialCrypto(KEY);
    const first = crypto.encrypt("afxp-secret-token");
    const second = crypto.encrypt("afxp-secret-token");
    expect(first.toString("utf8")).not.toContain("afxp-secret-token");
    expect(first.equals(second)).toBe(false);
  });

  it("换一把密钥解不开，收敛为错误", () => {
    const cipher = new CredentialCrypto(KEY).encrypt("afxp-secret-token");
    expect(() => new CredentialCrypto("cd".repeat(32)).decrypt(cipher))
      .toThrowError(expect.objectContaining({ code: "storage_failed" }));
  });

  it("密文被篡改即拒绝解密", () => {
    const crypto = new CredentialCrypto(KEY);
    const cipher = crypto.encrypt("afxp-secret-token");
    cipher[28] = cipher[28]! ^ 0xff;
    expect(() => crypto.decrypt(cipher)).toThrowError(expect.objectContaining({ code: "storage_failed" }));
  });

  it("过短或非法密钥一律拒绝构造", () => {
    expect(() => new CredentialCrypto("bad-key")).toThrowError(expect.objectContaining({ code: "not_configured" }));
    expect(() => new CredentialCrypto("")).toThrowError(expect.objectContaining({ code: "not_configured" }));
  });

  it("回显提示只暴露方案与末 4 位，不泄漏完整令牌", () => {
    expect(credentialHint("afxp-secret-token-1234")).toBe("Bearer ****1234");
    expect(credentialHint("afxp-secret-token-1234")).not.toContain("afxp-secret");
    expect(credentialHint("x")).toBe("Bearer ****x");
  });

  it("容得下最长令牌", () => {
    const crypto = new CredentialCrypto(KEY);
    const token = "t".repeat(CREDENTIAL_MAX);
    expect(crypto.decrypt(crypto.encrypt(token))).toBe(token);
  });
});
