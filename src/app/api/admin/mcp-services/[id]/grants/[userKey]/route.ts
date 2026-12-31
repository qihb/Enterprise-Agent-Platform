import { businessService } from "../../../../../../../db/client";
import { requireActor } from "../../../../../../../modules/auth/http";
import { grantRequest } from "../../../../../../../modules/business/http";
import { DocumentError } from "../../../../../../../modules/documents/errors";
import { authorize, failure, json } from "../../../../../../../modules/documents/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// 配置服务使用授权：主体可为员工（默认）或部门（?subjectType=department）。
// 默认关闭——只有显式 canUse=true 才对该主体开放；撤销时写 revoked_at。
export async function PUT(request: Request, context: { params: Promise<{ id: string; userKey: string }> }) {
  try {
    authorize(request, true);
    const { id, userKey } = await context.params;
    let serviceId: string;
    try { serviceId = decodeURIComponent(id).trim(); }
    catch { throw new DocumentError("invalid_request"); }
    if (!serviceId) throw new DocumentError("invalid_request");
    const grant = await grantRequest(request, userKey);
    const actor = await requireActor(request);
    const business = await businessService();
    await business.setGrant(actor, serviceId, { subjectType: grant.subjectType, subjectId: grant.subjectId }, grant.canUse);
    return json({ ok: true, serviceId, ...grant });
  } catch (error) {
    return failure(error);
  }
}
