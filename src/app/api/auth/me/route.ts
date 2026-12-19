import { authService } from "../../../../db/client";
import { authorize, failure, json } from "../../../../modules/documents/http";
import { readSessionCookie } from "../../../../modules/auth/session";
import { DocumentError } from "../../../../modules/documents/errors";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  try {
    authorize(request, false);
    const auth = await authService();
    let actor = null;
    const token = readSessionCookie(request);
    if (token) {
      try {
        actor = await auth.verifyToken(token);
      } catch (error) {
        if (!(error instanceof DocumentError && error.code === "unauthorized")) throw error;
      }
    }
    if (auth.providerName === "mock") {
      const mock = await auth.listMockAccounts();
      return json({
        provider: auth.providerName,
        actor,
        departments: mock.departments,
        mockUsers: mock.users,
      });
    }
    return json({ provider: auth.providerName, actor, departments: [] });
  } catch (error) {
    return failure(error);
  }
}
