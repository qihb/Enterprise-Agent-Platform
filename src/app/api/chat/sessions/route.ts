import { chatRepository } from "../../../../db/client";
import { requireActor } from "../../../../modules/auth/http";
import { authorize, failure, json } from "../../../../modules/documents/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// 当前登录用户的最近会话列表（按最近活跃倒序，标题在服务端解密）。
export async function GET(request: Request) {
  try {
    authorize(request, false);
    const actor = await requireActor(request);
    return json({ sessions: await (await chatRepository(actor)).listSessions() });
  } catch (error) {
    return failure(error);
  }
}

// 新建一条空白会话（「新对话」）；标题在首问时加密回填。
export async function POST(request: Request) {
  try {
    authorize(request, true);
    const actor = await requireActor(request);
    return json({ session: await (await chatRepository(actor)).createSession(null) });
  } catch (error) {
    return failure(error);
  }
}
