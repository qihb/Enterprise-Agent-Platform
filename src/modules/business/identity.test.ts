import { describe, expect, it } from "vitest";
import type { ActorContext } from "../auth/types";
import { IDENTITY_TTL_SECONDS, signIdentityCredential, verifyIdentityCredential } from "./identity";

// 员工身份凭证：服务端签发、远端验签；只携带身份声明，不携带任何授权指令。
// 通过调换密钥 / 篡改载荷 / 越过有效期验证「伪造一律无效」。

const SECRET = "a".repeat(64);
const actor: ActorContext = {
  sessionId: "s-1",
  userKey: "mock:demo-corp:emp-a",
  provider: "mock",
  tenantId: "demo-corp",
  externalUserId: "emp-a",
  displayName: "研发部员工 A",
  primaryDepartmentId: "dept-rd",
  departmentIds: ["dept-rd", "dept-root"],
  isPlatformAdmin: false,
  deptAdminScopes: [],
  managedDepartmentIds: [],
  delegatableDepartmentIds: [],
  canUpload: true,
};

describe("员工身份凭证签发与验签", () => {
  it("签发的凭证可被同一密钥验回身份声明", () => {
    const token = signIdentityCredential(actor, SECRET);
    const claims = verifyIdentityCredential(token, SECRET);
    expect(claims).toMatchObject({
      sub: actor.userKey,
      name: actor.displayName,
      departmentIds: ["dept-rd", "dept-root"],
      tenant: "demo-corp",
      provider: "mock",
    });
    expect(claims!.exp - claims!.iat).toBe(IDENTITY_TTL_SECONDS);
  });

  it("换用其它密钥验签失败", () => {
    const token = signIdentityCredential(actor, SECRET);
    expect(verifyIdentityCredential(token, "b".repeat(64))).toBeNull();
  });

  it("篡改载荷即失效", () => {
    const token = signIdentityCredential(actor, SECRET);
    const [payload, signature] = token.split(".");
    const forged = Buffer.from(JSON.stringify({ ...JSON.parse(Buffer.from(payload!, "base64url").toString("utf8")), sub: "mock:demo-corp:admin" }), "utf8");
    expect(verifyIdentityCredential(`${forged.toString("base64url")}.${signature}`, SECRET)).toBeNull();
  });

  it("结构非法、缺少签名的凭证一律无效", () => {
    expect(verifyIdentityCredential("", SECRET)).toBeNull();
    expect(verifyIdentityCredential("only-one-part", SECRET)).toBeNull();
    expect(verifyIdentityCredential("a.b.c", SECRET)).toBeNull();
  });

  it("超过有效期即失效", () => {
    const now = Date.UTC(2026, 11, 31, 0, 0, 0);
    const token = signIdentityCredential(actor, SECRET, now);
    expect(verifyIdentityCredential(token, SECRET, now + IDENTITY_TTL_SECONDS * 1000 - 1)).not.toBeNull();
    expect(verifyIdentityCredential(token, SECRET, now + IDENTITY_TTL_SECONDS * 1000 + 1)).toBeNull();
  });

  it("未配置密钥（空串）时不签发有效凭证", () => {
    const token = signIdentityCredential(actor, "");
    expect(verifyIdentityCredential(token, "")).toBeNull();
  });

  it("每次签发的 jti 互不相同", () => {
    const first = verifyIdentityCredential(signIdentityCredential(actor, SECRET), SECRET);
    const second = verifyIdentityCredential(signIdentityCredential(actor, SECRET), SECRET);
    expect(first!.jti).not.toBe(second!.jti);
  });
});
