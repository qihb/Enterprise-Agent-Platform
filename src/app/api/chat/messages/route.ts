import { chatRepository } from "../../../../db/client";
import { CHAT_RESTORE_LIMIT } from "../../../../db/chat-repository";
import { requireActor } from "../../../../modules/auth/http";
import { DocumentError } from "../../../../modules/documents/errors";
import { authorize, failure, json } from "../../../../modules/documents/http";
import { sessionIdFromQuery } from "../../../../modules/qa/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// 读取指定会话（未指定则最近活跃会话）的消息，按时间正序返回，用于窗口恢复。
export async function GET(request: Request) {
  try {
    authorize(request, false);
    const actor = await requireActor(request);
    const chat = await chatRepository(actor);
    const requested = sessionIdFromQuery(request);
    if (requested && !await chat.findSession(requested)) throw new DocumentError("not_found");
    const session = requested ? null : await chat.latestSession();
    const sessionId = requested ?? session?.id ?? null;
    const messages = sessionId ? await chat.recent(sessionId, CHAT_RESTORE_LIMIT) : [];
    return json({ sessionId, messages });
  } catch (error) {
    return failure(error);
  }
}

// 清空：传入 sessionId 则删除该会话；不传则删除最近活跃会话（保持向后兼容）。
export async function DELETE(request: Request) {
  try {
    authorize(request, true);
    const actor = await requireActor(request);
    const chat = await chatRepository(actor);
    const requested = sessionIdFromQuery(request);
    if (requested) {
      if (!await chat.deleteSession(requested)) throw new DocumentError("not_found");
    } else {
      const session = await chat.latestSession();
      if (session) await chat.deleteSession(session.id);
    }
    return json({ cleared: true });
  } catch (error) {
    return failure(error);
  }
}
