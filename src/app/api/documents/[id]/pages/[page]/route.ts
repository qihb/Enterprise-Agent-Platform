import { parsingService } from "../../../../../../db/client";
import { requireActor } from "../../../../../../modules/auth/http";
import { DocumentError, UUID } from "../../../../../../modules/documents/errors";
import { authorize, failure, json } from "../../../../../../modules/documents/http";
import { MAX_BLOCKS } from "../../../../../../modules/parsing/types";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// 路径保持 /pages/[page] 以兼容既有前端；语义已泛化为按「块」读取（page 即 blockIndex）。
export async function GET(request: Request, context: { params: Promise<{ id: string; page: string }> }) {
  try {
    authorize(request, false);
    const { id, page } = await context.params;
    if (!UUID.test(id) || !/^[1-9]\d{0,3}$/.test(page) || Number(page) > MAX_BLOCKS) throw new DocumentError("not_found");
    const actor = await requireActor(request);
    return json({ page: await (await parsingService(actor)).block(id, Number(page)) });
  } catch (error) { return failure(error); }
}
