import { authService } from "../../../../db/client";
import { buildCookie, createRawToken, OAUTH_STATE_COOKIE } from "../../../../modules/auth/session";
import { authorize, failure } from "../../../../modules/documents/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  try {
    authorize(request, false);
    const auth = await authService();
    const state = createRawToken().slice(0, 32);
    const target = auth.feishuAuthorizeUrl(state);
    return new Response(null, {
      status: 302,
      headers: {
        location: target,
        "cache-control": "no-store",
        "set-cookie": buildCookie(OAUTH_STATE_COOKIE, state, 600),
      },
    });
  } catch (error) {
    return failure(error);
  }
}
