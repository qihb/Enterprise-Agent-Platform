import { chatRepository } from "../../../../db/client";
import { CHAT_RESTORE_LIMIT } from "../../../../db/chat-repository";
import { requireActor } from "../../../../modules/auth/http";
import { authorize, failure, json } from "../../../../modules/documents/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// 读取当前登录用户最近若干条问答，按时间正序返回，用于窗口恢复。
export async function GET(request: Request) {
  try {
    authorize(request, false);
    const actor = await requireActor(request);
    return json({ messages: await (await chatRepository(actor)).recent(CHAT_RESTORE_LIMIT) });
  } catch (error) {
    return failure(error);
  }
}

// 清空当前登录用户的会话（「新对话」）。
export async function DELETE(request: Request) {
  try {
    authorize(request, true);
    const actor = await requireActor(request);
    await (await chatRepository(actor)).clear();
    return json({ cleared: true });
  } catch (error) {
    return failure(error);
  }
}
