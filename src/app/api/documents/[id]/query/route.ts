import { qaService } from "../../../../../db/client";
import { requireActor } from "../../../../../modules/auth/http";
import { DocumentError, UUID } from "../../../../../modules/documents/errors";
import { authorize, failure, json } from "../../../../../modules/documents/http";
import { questionFrom } from "../../../../../modules/qa/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(request: Request, context: { params: Promise<{ id: string }> }) {
  try {
    authorize(request, true);
    const { id } = await context.params;
    if (!UUID.test(id)) throw new DocumentError("not_found");
    const question = await questionFrom(request);
    const actor = await requireActor(request);
    return json(await (await qaService(actor)).ask({ question: question.question, documentId: id, history: question.history }));
  } catch (error) {
    return failure(error);
  }
}
