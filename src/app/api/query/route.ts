import { qaService } from "../../../db/client";
import { requireActor } from "../../../modules/auth/http";
import { authorize, failure, json } from "../../../modules/documents/http";
import { questionFrom } from "../../../modules/qa/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(request: Request) {
  try {
    authorize(request, true);
    const { question, history } = await questionFrom(request);
    const actor = await requireActor(request);
    return json(await (await qaService(actor)).ask({ question, history }));
  } catch (error) {
    return failure(error);
  }
}
