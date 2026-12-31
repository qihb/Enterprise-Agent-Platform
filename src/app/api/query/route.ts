import { chatRepository, qaService } from "../../../db/client";
import type { PgChat } from "../../../db/chat-repository";
import type { AgentResult } from "../../../modules/agent/types";
import { requireActor } from "../../../modules/auth/http";
import { DocumentError } from "../../../modules/documents/errors";
import { authorize, failure, json } from "../../../modules/documents/http";
import { HISTORY_MAX_TURNS, questionFrom, streamAnswer, turnsFromMessages, wantsStream } from "../../../modules/qa/http";
import type { QaService } from "../../../modules/qa/service";
import { compressiblePending, SUMMARIZE_THRESHOLD } from "../../../modules/qa/summary";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// 会话滚动摘要：只压较早的对话、末尾最近若干条留给历史窗口，并把上一条摘要一起合并，加密追加落库。
async function rollSummary(chat: PgChat, service: QaService, sessionId: string) {
  const pending = await chat.uncompressedMessages(sessionId);
  const compressible = compressiblePending(pending);
  if (compressible.length <= SUMMARIZE_THRESHOLD) return;
  const previous = await chat.latestSummary(sessionId);
  const summary = await service.rollingSummary({
    history: turnsFromMessages(compressible, compressible.length),
    previousSummary: previous?.summary ?? null,
  });
  if (!summary) return;
  await chat.appendSummary({
    sessionId,
    throughMessageId: compressible[compressible.length - 1]!.id,
    messageCount: (previous?.messageCount ?? 0) + compressible.length,
    summary,
  });
}

// 落库本轮问答，并异步触发滚动摘要；摘要失败不影响已生成回答。
// 只记本轮涉及的业务服务编号（不落业务正文），供停用 / 撤权后历史证据不再外发。
async function remember(chat: PgChat, service: QaService, sessionId: string, question: string, result: AgentResult) {
  const serviceIds = [...new Set((result.business ?? []).map((item) => item.serviceId))];
  await chat.appendRound(sessionId, { question, answer: result.answer ?? "", citations: result.citations, serviceIds });
  void rollSummary(chat, service, sessionId).catch(() => {});
}

// 跨资料库提问：按会话隔离上下文（历史 + 滚动摘要），默认返回 JSON，Accept: text/event-stream 时返回 SSE。
// 未传 sessionId 时自动新建会话并在标题写首问；问答成功后追加本轮记忆。
export async function POST(request: Request) {
  try {
    authorize(request, true);
    const body = await questionFrom(request);
    const actor = await requireActor(request);
    const chat = await chatRepository(actor);
    const service = await qaService(actor);

    // 定位会话：传入则校验归属，未传则新建空白会话。
    let sessionId: string;
    if (body.sessionId) {
      const session = await chat.findSession(body.sessionId);
      if (!session) throw new DocumentError("not_found");
      sessionId = session.id;
    } else {
      sessionId = (await chat.createSession(null)).id;
    }

    const history = turnsFromMessages(await chat.recent(sessionId, HISTORY_MAX_TURNS), HISTORY_MAX_TURNS);
    const summary = (await chat.latestSummary(sessionId))?.summary ?? null;
    const ask = { question: body.question, history, summary };

    if (!wantsStream(request)) {
      const result = await service.ask(ask);
      await remember(chat, service, sessionId, body.question, result);
      return json({ ...result, sessionId });
    }

    return streamAnswer(request, async (sink) => {
      const result = await service.ask({ ...ask, signal: sink.signal, onDelta: sink.onDelta, onStatus: sink.onStatus });
      try { await remember(chat, service, sessionId, body.question, result); } catch { /* 记忆落库失败不影响已生成回答 */ }
      return { ...result, sessionId };
    });
  } catch (error) {
    return failure(error);
  }
}
