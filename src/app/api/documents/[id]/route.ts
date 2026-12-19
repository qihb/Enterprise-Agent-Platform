import { documentService } from "../../../../db/client";
import { requireActor } from "../../../../modules/auth/http";
import { DocumentError } from "../../../../modules/documents/errors";
import { authorize, failure, json } from "../../../../modules/documents/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function DELETE(request: Request, context: { params: Promise<{ id: string }> }) {
  try {
    authorize(request, true);
    const { id } = await context.params;
    const actor = await requireActor(request);
    return json(await (await documentService(actor)).remove(id));
  } catch (error) {
    return failure(error);
  }
}

// 人工修正资料类型：仅接受 JSON 与受控词表内的取值，长度和取值范围由服务层校验。
export async function PATCH(request: Request, context: { params: Promise<{ id: string }> }) {
  try {
    authorize(request, true);
    const { id } = await context.params;
    if (request.headers.get("content-type")?.split(";")[0].trim() !== "application/json") {
      throw new DocumentError("invalid_type");
    }
    const body = await request.json().catch(() => null) as { documentType?: unknown } | null;
    const actor = await requireActor(request);
    return json(await (await documentService(actor)).setType(id, body?.documentType));
  } catch (error) {
    return failure(error);
  }
}
