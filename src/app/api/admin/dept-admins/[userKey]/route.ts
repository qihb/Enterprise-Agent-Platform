import { authService } from "../../../../../db/client";
import { parseJsonBody, requireActor } from "../../../../../modules/auth/http";
import { DocumentError } from "../../../../../modules/documents/errors";
import { authorize, failure, json } from "../../../../../modules/documents/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function PATCH(request: Request, context: { params: Promise<{ userKey: string }> }) {
  try {
    authorize(request, true);
    const body = await parseJsonBody<{
      departmentId?: unknown;
      enabled?: unknown;
      canDelegateUpload?: unknown;
    }>(request);
    if (typeof body.departmentId !== "string" || !body.departmentId.trim() || typeof body.enabled !== "boolean") {
      throw new DocumentError("invalid_request");
    }
    const actor = await requireActor(request);
    const { userKey } = await context.params;
    let decoded: string;
    try { decoded = decodeURIComponent(userKey).trim(); }
    catch { throw new DocumentError("invalid_request"); }
    if (!decoded) throw new DocumentError("invalid_request");
    const auth = await authService();
    await auth.setDeptAdmin(actor, decoded, {
      departmentId: body.departmentId.trim(),
      enabled: body.enabled,
      canDelegateUpload: Boolean(body.canDelegateUpload),
    });
    return json({ ok: true });
  } catch (error) {
    return failure(error);
  }
}
