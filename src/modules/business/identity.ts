import { createHmac, randomUUID, timingSafeEqual } from "node:crypto";
import type { ActorContext } from "../auth/types";

// 员工身份凭证：由服务端用专用签名密钥为当前员工签发一次性短时凭证，
// 随每次业务取数一起发给远端业务系统，由源端据此判断「本人能看到什么」。
// 只携带身份声明（谁 / 属于哪些部门），不携带任何授权指令，也不进日志。

export const IDENTITY_HEADER = "x-eap-identity";
// 一次性凭证有效期：取数请求应即时完成，短窗口足以覆盖网络往返。
export const IDENTITY_TTL_SECONDS = 120;

export type IdentityClaims = {
  sub: string;
  name: string;
  departmentIds: string[];
  tenant: string;
  provider: string;
  jti: string;
  iat: number;
  exp: number;
};

function base64url(buffer: Buffer): string {
  return buffer.toString("base64url");
}

function signature(payload: string, secret: string): Buffer {
  return createHmac("sha256", secret).update(payload).digest();
}

// 签发：payload.signature（均 base64url）。secret 为空视为能力未配置，由调用方整体关闭。
export function signIdentityCredential(actor: ActorContext, secret: string, nowMs = Date.now()): string {
  const iat = Math.floor(nowMs / 1000);
  const claims: IdentityClaims = {
    sub: actor.userKey,
    name: actor.displayName,
    departmentIds: [...actor.departmentIds],
    tenant: actor.tenantId,
    provider: actor.provider,
    jti: randomUUID(),
    iat,
    exp: iat + IDENTITY_TTL_SECONDS,
  };
  const payload = base64url(Buffer.from(JSON.stringify(claims), "utf8"));
  return `${payload}.${base64url(signature(payload, secret))}`;
}

// 校验：签名不符、结构非法或已过期一律返回 null（由业务系统自行决定如何回应）。
export function verifyIdentityCredential(token: string, secret: string, nowMs = Date.now()): IdentityClaims | null {
  if (!secret) return null;
  const parts = token.split(".");
  if (parts.length !== 2) return null;
  const [payload, given] = parts as [string, string];
  if (!payload || !given) return null;
  let provided: Buffer;
  try {
    provided = Buffer.from(given, "base64url");
  } catch {
    return null;
  }
  const expected = signature(payload, secret);
  if (provided.length !== expected.length || !timingSafeEqual(provided, expected)) return null;
  let claims: IdentityClaims;
  try {
    claims = JSON.parse(Buffer.from(payload, "base64url").toString("utf8")) as IdentityClaims;
  } catch {
    return null;
  }
  if (!claims || typeof claims.sub !== "string" || typeof claims.exp !== "number"
    || !Array.isArray(claims.departmentIds) || claims.exp * 1000 < nowMs) {
    return null;
  }
  return claims;
}
