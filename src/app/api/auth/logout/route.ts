import { authService } from "../../../../db/client";
import { jsonWithCookie } from "../../../../modules/auth/http";
import { clearCookie, readSessionCookie, SESSION_COOKIE } from "../../../../modules/auth/session";
import { authorize, failure } from "../../../../modules/documents/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(request: Request) {
  try {
    authorize(request, true);
    const auth = await authService();
    await auth.logout(readSessionCookie(request));
    return jsonWithCookie({ ok: true }, clearCookie(SESSION_COOKIE));
  } catch (error) {
    return failure(error);
  }
}
