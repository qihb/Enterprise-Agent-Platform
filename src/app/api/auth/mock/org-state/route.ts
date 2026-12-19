import { authService } from "../../../../../db/client";
import { parseJsonBody } from "../../../../../modules/auth/http";
import { resetMockOrg, updateMockOrgMember } from "../../../../../modules/auth/mock-provider";
import type { UserStatus } from "../../../../../modules/auth/types";
import { DocumentError } from "../../../../../modules/documents/errors";
import { authorize, failure, json } from "../../../../../modules/documents/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(request: Request) {
  try {
    authorize(request, true);
    if (process.env.NODE_ENV === "production") throw new DocumentError("forbidden");
    const auth = await authService();
    if (auth.providerName !== "mock") throw new DocumentError("forbidden");
    const body = await parseJsonBody<{
      reset?: unknown;
      userKey?: unknown;
      primaryDepartmentId?: unknown;
      status?: unknown;
    }>(request);

    if (body.reset === true) {
      resetMockOrg();
      return json(await auth.listMockAccounts());
    }
    if (typeof body.userKey !== "string" || !body.userKey.trim()) {
      throw new DocumentError("invalid_request");
    }
    const patch: { primaryDepartmentId?: string; status?: UserStatus } = {};
    if (typeof body.primaryDepartmentId === "string" && body.primaryDepartmentId.trim()) {
      patch.primaryDepartmentId = body.primaryDepartmentId.trim();
    }
    if (body.status === "active" || body.status === "inactive") {
      patch.status = body.status;
    }
    const updated = updateMockOrgMember(body.userKey.trim(), patch);
    if (patch.status === "inactive") {
      await auth.revokeUser(updated.userKey);
    }
    return json({ user: updated, ...(await auth.listMockAccounts()) });
  } catch (error) {
    return failure(error);
  }
}
