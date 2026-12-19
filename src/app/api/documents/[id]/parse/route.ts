import { parsingService } from "../../../../../db/client";
import { requireActor } from "../../../../../modules/auth/http";
import { DocumentError, UUID } from "../../../../../modules/documents/errors";
import { authorize, failure, json } from "../../../../../modules/documents/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
type Context = { params: Promise<{ id: string }> };

export async function GET(request: Request, context: Context) {
  try {
    authorize(request, false);
    const { id } = await context.params;
    if (!UUID.test(id)) throw new DocumentError("not_found");
    const actor = await requireActor(request);
    return json({ job: await (await parsingService(actor)).status(id) });
  } catch (error) { return failure(error); }
}

export async function POST(request: Request, context: Context) {
  try {
    authorize(request, true);
    const { id } = await context.params;
    if (!UUID.test(id)) throw new DocumentError("not_found");
    const actor = await requireActor(request);
    return json({ job: await (await parsingService(actor)).enqueue(id) }, 202);
  } catch (error) { return failure(error); }
}
