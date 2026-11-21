import { parsingService } from "../../../../../db/client";
import { authorize, failure, json } from "../../../../../modules/documents/http";
import { DocumentError, UUID } from "../../../../../modules/documents/errors";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
type Context = { params: Promise<{ id: string }> };
export async function GET(request: Request, context: Context) {
  try {
    authorize(request, false);
    const { id } = await context.params;
    if (!UUID.test(id)) throw new DocumentError("not_found");
    return json({ job: await (await parsingService()).status(id) });
  } catch (error) { return failure(error); }
}
export async function POST(request: Request, context: Context) {
  try {
    authorize(request, true);
    const { id } = await context.params;
    if (!UUID.test(id)) throw new DocumentError("not_found");
    return json({ job: await (await parsingService()).enqueue(id) }, 202);
  } catch (error) { return failure(error); }
}
