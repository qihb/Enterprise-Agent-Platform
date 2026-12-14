import { qaService } from "../../../../../db/client";
import { authorize, failure, json } from "../../../../../modules/documents/http";
import { DocumentError, UUID } from "../../../../../modules/documents/errors";
import { questionFrom } from "../../../../../modules/qa/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(request: Request, context: { params: Promise<{ id: string }> }) {
  try {
    authorize(request, true);
    const { id } = await context.params;
    if (!UUID.test(id)) throw new DocumentError("not_found");
    const question = await questionFrom(request);
    return json(await (await qaService()).ask({ question: question.question, documentId: id, history: question.history }));
  } catch (error) {
    return failure(error);
  }
}
