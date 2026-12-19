import { authService } from "../../../../db/client";
import { readConfig } from "../../../../db/config";
import { buildCookie, clearCookie, OAUTH_STATE_COOKIE, parseCookie, SESSION_COOKIE } from "../../../../modules/auth/session";
import { DocumentError } from "../../../../modules/documents/errors";
import { authorize, failure } from "../../../../modules/documents/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  try {
    authorize(request, false);
    const url = new URL(request.url);
    const code = url.searchParams.get("code")?.trim() ?? "";
    const state = url.searchParams.get("state")?.trim() ?? "";
    const expectedState = parseCookie(request.headers.get("cookie"), OAUTH_STATE_COOKIE);
    if (!code || !state || !expectedState || state !== expectedState) {
      throw new DocumentError("unauthorized");
    }
    const auth = await authService();
    const { token } = await auth.loginWithFeishuCode(code);
    const ttl = readConfig().auth.sessionTtlSeconds;
    const headers = new Headers({
      location: "/",
      "cache-control": "no-store",
    });
    headers.append("set-cookie", buildCookie(SESSION_COOKIE, token, ttl));
    headers.append("set-cookie", clearCookie(OAUTH_STATE_COOKIE));
    return new Response(null, { status: 302, headers });
  } catch (error) {
    return failure(error);
  }
}
