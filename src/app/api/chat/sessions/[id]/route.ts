import { chatRepository } from "../../../../../db/client";
import { requireActor } from "../../../../../modules/auth/http";
import { DocumentError, UUID } from "../../../../../modules/documents/errors";
import { authorize, failure, json } from "../../../../../modules/documents/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// 删除单个会话（级联其消息与摘要）；越权或不存在一律按不存在处理。
export async function DELETE(request: Request, context: { params: Promise<{ id: string }> }) {
  try {
    authorize(request, true);
    const { id } = await context.params;
    if (!UUID.test(id)) throw new DocumentError("not_found");
    const actor = await requireActor(request);
    const deleted = await (await chatRepository(actor)).deleteSession(id);
    if (!deleted) throw new DocumentError("not_found");
    return json({ deleted: true });
  } catch (error) {
    return failure(error);
  }
}
