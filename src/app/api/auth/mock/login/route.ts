import { authService } from "../../../../../db/client";
import { readConfig } from "../../../../../db/config";
import { jsonWithCookie, parseJsonBody } from "../../../../../modules/auth/http";
import { buildCookie, SESSION_COOKIE } from "../../../../../modules/auth/session";
import { DocumentError } from "../../../../../modules/documents/errors";
import { authorize, failure } from "../../../../../modules/documents/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(request: Request) {
  try {
    authorize(request, true);
    if (process.env.NODE_ENV === "production") throw new DocumentError("forbidden");
    const body = await parseJsonBody<{ externalUserId?: unknown }>(request);
    if (typeof body.externalUserId !== "string" || !body.externalUserId.trim()) {
      throw new DocumentError("invalid_request");
    }
    const auth = await authService();
    const { token, actor } = await auth.loginWithMock(body.externalUserId.trim());
    const ttl = readConfig().auth.sessionTtlSeconds;
    return jsonWithCookie({ actor }, buildCookie(SESSION_COOKIE, token, ttl));
  } catch (error) {
    return failure(error);
  }
}
