import { parsingService } from "../../../../../../db/client";
import { authorize, failure, json } from "../../../../../../modules/documents/http";
import { DocumentError, UUID } from "../../../../../../modules/documents/errors";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export async function GET(request: Request, context: { params: Promise<{ id: string; page: string }> }) {
  try {
    authorize(request, false);
    const { id, page } = await context.params;
    if (!UUID.test(id) || !/^[1-9]\d{0,2}$/.test(page) || Number(page) > 200) throw new DocumentError("not_found");
    return json({ page: await (await parsingService()).page(id, Number(page)) });
  } catch (error) { return failure(error); }
}
