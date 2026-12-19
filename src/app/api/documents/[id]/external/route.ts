import { documentService } from "../../../../../db/client";
import { parseJsonBody, requireActor } from "../../../../../modules/auth/http";
import { DocumentError, UUID } from "../../../../../modules/documents/errors";
import { authorize, failure, json } from "../../../../../modules/documents/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// 独立的「批准/禁止外发」开关：只切换 external_allowed，不改变共享范围。
export async function POST(request: Request, context: { params: Promise<{ id: string }> }) {
  try {
    authorize(request, true);
    const { id } = await context.params;
    if (!UUID.test(id)) throw new DocumentError("not_found");
    const body = await parseJsonBody<{ externalAllowed?: unknown }>(request);
    const actor = await requireActor(request);
    return json(await (await documentService(actor)).setExternalAllowed(id, body.externalAllowed));
  } catch (error) {
    return failure(error);
  }
}
