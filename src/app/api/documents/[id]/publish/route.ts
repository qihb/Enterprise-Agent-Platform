import { documentService } from "../../../../../db/client";
import { parseJsonBody, requireActor } from "../../../../../modules/auth/http";
import type { DocumentClassification } from "../../../../../modules/documents/types";
import { authorize, failure, json } from "../../../../../modules/documents/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(request: Request, context: { params: Promise<{ id: string }> }) {
  try {
    authorize(request, true);
    const body = request.headers.get("content-type")?.includes("application/json")
      ? await parseJsonBody<{ departmentId?: unknown; classification?: unknown; externalAllowed?: unknown }>(request)
      : {};
    const actor = await requireActor(request);
    const { id } = await context.params;
    const result = await (await documentService(actor)).publish(id, {
      departmentId: typeof body.departmentId === "string" ? body.departmentId : undefined,
      classification: typeof body.classification === "string" ? body.classification as DocumentClassification : undefined,
      externalAllowed: typeof body.externalAllowed === "boolean" ? body.externalAllowed : undefined,
    });
    return json(result);
  } catch (error) {
    return failure(error);
  }
}
