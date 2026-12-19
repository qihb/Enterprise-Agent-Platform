import { parsingService } from "../../../../../../db/client";
import { requireActor } from "../../../../../../modules/auth/http";
import { DocumentError, UUID } from "../../../../../../modules/documents/errors";
import { authorize, failure, json } from "../../../../../../modules/documents/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: Request, context: { params: Promise<{ id: string; page: string }> }) {
  try {
    authorize(request, false);
    const { id, page } = await context.params;
    if (!UUID.test(id) || !/^[1-9]\d{0,2}$/.test(page) || Number(page) > 200) throw new DocumentError("not_found");
    const actor = await requireActor(request);
    return json({ page: await (await parsingService(actor)).page(id, Number(page)) });
  } catch (error) { return failure(error); }
}
