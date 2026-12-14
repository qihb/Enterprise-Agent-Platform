import type { Turn } from "../agent/types";
import { DocumentError } from "../documents/errors";

// 历史会话由前端随请求带回，服务端不落库。限制轮数与单条长度，畸形条目直接丢弃，不影响主流程。
export const HISTORY_MAX_TURNS = 8;
const TURN_MAX_CHARS = 1000;

// 问答请求体：仅接受 JSON 与 question 字符串；history 可选。长度与内容由服务层统一校验。
export async function questionFrom(request: Request): Promise<{ question: string; history: Turn[] }> {
  if (request.headers.get("content-type")?.split(";")[0].trim() !== "application/json") {
    throw new DocumentError("invalid_query");
  }
  const body = await request.json().catch(() => null) as { question?: unknown; history?: unknown } | null;
  if (!body || typeof body.question !== "string") throw new DocumentError("invalid_query");
  return { question: body.question, history: historyFrom(body.history) };
}

// 逐条校验历史：只接受 user/assistant 两种角色与非空文本，截断超长内容并只保留最近若干轮。
export function historyFrom(value: unknown): Turn[] {
  if (!Array.isArray(value)) return [];
  const turns: Turn[] = [];
  for (const item of value) {
    if (!item || typeof item !== "object") continue;
    const { role, content } = item as { role?: unknown; content?: unknown };
    if ((role !== "user" && role !== "assistant") || typeof content !== "string") continue;
    const text = [...content.trim()].slice(0, TURN_MAX_CHARS).join("");
    if (!text) continue;
    turns.push({ role, content: text });
  }
  return turns.slice(-HISTORY_MAX_TURNS);
}
