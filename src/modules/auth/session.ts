import { createHash, randomBytes } from "node:crypto";

export const SESSION_COOKIE = "eap_session";
export const OAUTH_STATE_COOKIE = "eap_oauth_state";

export function createRawToken() {
  return randomBytes(32).toString("hex");
}

export function hashToken(rawToken: string) {
  return createHash("sha256").update(rawToken).digest("hex");
}

export function parseCookie(header: string | null, name: string): string | null {
  if (!header) return null;
  for (const part of header.split(";")) {
    const idx = part.indexOf("=");
    if (idx < 0) continue;
    const key = part.slice(0, idx).trim();
    if (key === name) {
      const value = part.slice(idx + 1).trim();
      return value ? decodeURIComponent(value) : null;
    }
  }
  return null;
}

export function readSessionCookie(request: Request): string | null {
  return parseCookie(request.headers.get("cookie"), SESSION_COOKIE);
}

export function buildCookie(name: string, value: string, maxAgeSeconds: number, secure = process.env.NODE_ENV === "production") {
  const parts = [
    `${name}=${encodeURIComponent(value)}`,
    "Path=/",
    "HttpOnly",
    "SameSite=Lax",
    `Max-Age=${Math.max(0, Math.floor(maxAgeSeconds))}`,
  ];
  if (secure) parts.push("Secure");
  return parts.join("; ");
}

export function clearCookie(name: string, secure = process.env.NODE_ENV === "production") {
  return buildCookie(name, "", 0, secure);
}
