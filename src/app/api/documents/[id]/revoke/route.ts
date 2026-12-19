import { documentService } from "../../../../../db/client";
import { requireActor } from "../../../../../modules/auth/http";
import { authorize, failure, json } from "../../../../../modules/documents/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(request: Request, context: { params: Promise<{ id: string }> }) {
  try {
    authorize(request, true);
    const actor = await requireActor(request);
    const { id } = await context.params;
    return json(await (await documentService(actor)).revoke(id));
  } catch (error) {
    return failure(error);
  }
}
