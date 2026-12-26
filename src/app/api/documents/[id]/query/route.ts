import { qaService } from "../../../../../db/client";
import { requireActor } from "../../../../../modules/auth/http";
import { DocumentError, UUID } from "../../../../../modules/documents/errors";
import { authorize, failure, json } from "../../../../../modules/documents/http";
import { questionFrom, streamAnswer, wantsStream } from "../../../../../modules/qa/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// 单份资料内提问：历史由前端会话内维护；默认返回 JSON，Accept: text/event-stream 时返回 SSE 并支持断开中止。
export async function POST(request: Request, context: { params: Promise<{ id: string }> }) {
  try {
    authorize(request, true);
    const { id } = await context.params;
    if (!UUID.test(id)) throw new DocumentError("not_found");
    const body = await questionFrom(request);
    const actor = await requireActor(request);
    const service = await qaService(actor);
    if (!wantsStream(request)) {
      return json(await service.ask({ question: body.question, documentId: id, history: body.history }));
    }
    return streamAnswer(request, (sink) => service.ask({
      question: body.question, documentId: id, history: body.history,
      signal: sink.signal, onDelta: sink.onDelta, onStatus: sink.onStatus,
    }));
  } catch (error) {
    return failure(error);
  }
}
