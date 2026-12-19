import { chatRepository, qaService } from "../../../db/client";
import { requireActor } from "../../../modules/auth/http";
import { authorize, failure, json } from "../../../modules/documents/http";
import { HISTORY_MAX_TURNS, historyFrom, questionFrom } from "../../../modules/qa/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// 跨资料库提问：历史以服务端记忆为准（按登录用户读取最近若干轮），请求体只需 question。
// 问答口径、逐份外发判定与审计完全不变；问答成功后把本轮问答追加进该用户的记忆。
export async function POST(request: Request) {
  try {
    authorize(request, true);
    const { question } = await questionFrom(request);
    const actor = await requireActor(request);
    const chat = await chatRepository(actor);
    const history = historyFrom(await chat.recent(HISTORY_MAX_TURNS));
    const result = await (await qaService(actor)).ask({ question, history });
    await chat.appendRound({ question, answer: result.answer ?? "", citations: result.citations });
    return json(result);
  } catch (error) {
    return failure(error);
  }
}
