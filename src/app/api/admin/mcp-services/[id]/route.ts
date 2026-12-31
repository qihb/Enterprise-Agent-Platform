import { businessService } from "../../../../../db/client";
import { requireActor } from "../../../../../modules/auth/http";
import { serviceUpdateFrom } from "../../../../../modules/business/http";
import { DocumentError } from "../../../../../modules/documents/errors";
import { authorize, failure, json } from "../../../../../modules/documents/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// 启用 / 停用 / 修改契约：未提供的字段沿用现状；停用即断流（历史证据不再外发由会话侧执行）。
export async function PATCH(request: Request, context: { params: Promise<{ id: string }> }) {
  try {
    authorize(request, true);
    const input = await serviceUpdateFrom(request);
    const actor = await requireActor(request);
    const { id } = await context.params;
    let decoded: string;
    try { decoded = decodeURIComponent(id).trim(); }
    catch { throw new DocumentError("invalid_request"); }
    if (!decoded) throw new DocumentError("invalid_request");
    const business = await businessService();
    const service = await business.updateService(actor, decoded, input);
    return json({ ok: true, service });
  } catch (error) {
    return failure(error);
  }
}
