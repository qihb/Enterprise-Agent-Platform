import type { Turn } from "../agent/types";
import { DocumentError, errors, UUID } from "../documents/errors";

// 历史会话由服务端按会话提供；请求体可携带 sessionId 指定会话，未带则沿用最近活跃会话或新建。
export const HISTORY_MAX_TURNS = 8;
const TURN_MAX_CHARS = 1000;

export type QuestionBody = { question: string; history: Turn[]; sessionId: string | null };

// 问答请求体：仅接受 JSON 与 question 字符串；history 与 sessionId 可选。长度与内容由服务层统一校验。
export async function questionFrom(request: Request): Promise<QuestionBody> {
  if (request.headers.get("content-type")?.split(";")[0].trim() !== "application/json") {
    throw new DocumentError("invalid_query");
  }
  const body = await request.json().catch(() => null) as { question?: unknown; history?: unknown; sessionId?: unknown } | null;
  if (!body || typeof body.question !== "string") throw new DocumentError("invalid_query");
  return { question: body.question, history: historyFrom(body.history), sessionId: sessionIdFrom(body.sessionId) };
}

// 会话编号必须是合法 uuid，否则按未指定处理（由服务端新建会话）。
export function sessionIdFrom(value: unknown): string | null {
  return typeof value === "string" && UUID.test(value) ? value : null;
}

export function sessionIdFromQuery(request: Request): string | null {
  return sessionIdFrom(new URL(request.url).searchParams.get("sessionId"));
}

// 请求头带 Accept: text/event-stream 时走 SSE 流式返回，否则保持默认 JSON（向后兼容）。
export function wantsStream(request: Request): boolean {
  return request.headers.get("accept")?.includes("text/event-stream") ?? false;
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
    turns.push({ role, content: text, documentIds: documentIdsFrom((item as { documentIds?: unknown }).documentIds) });
  }
  return turns.slice(-HISTORY_MAX_TURNS);
}

// 历史轮次引用的资料编号：仅用于发往外部模型前的权限二次过滤；非法项直接丢弃。
function documentIdsFrom(value: unknown): string[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const ids = value.filter((item): item is string => typeof item === "string" && UUID.test(item));
  return ids.length ? [...new Set(ids)] : undefined;
}

// SSE 响应头：禁用缓冲与转换，保证逐字增量即时到达客户端。
export const SSE_HEADERS = {
  "content-type": "text/event-stream; charset=utf-8",
  "cache-control": "no-store, no-transform",
  "x-accel-buffering": "no",
};

export function sseFrame(event: string, data: unknown): string {
  return `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
}

// 会话历史消息 → 标准多轮轮次；携带引用资料编号与业务服务编号，供发往外部模型前的权限二次过滤。
type StoredTurn = {
  role: "user" | "assistant";
  content: string;
  citations?: readonly { documentId: string }[] | null;
  serviceIds?: readonly string[] | null;
};

export function turnsFromMessages(messages: readonly StoredTurn[], limit: number): Turn[] {
  return messages.slice(-limit).map((message) => {
    const ids = message.citations?.map((citation) => citation.documentId);
    const serviceIds = message.serviceIds?.length ? [...new Set(message.serviceIds)] : undefined;
    return {
      role: message.role,
      content: message.content,
      ...(ids?.length ? { documentIds: [...new Set(ids)] } : {}),
      ...(serviceIds ? { serviceIds } : {}),
    };
  });
}

export type AnswerStreamSink = {
  signal: AbortSignal;
  onStatus: (stage: "rewriting" | "retrieving" | "answering") => void;
  onDelta: (delta: string) => void;
};

// SSE 应答：status / delta / done / error 四类事件；客户端断开即中止上游模型请求。
export function streamAnswer(request: Request, work: (sink: AnswerStreamSink) => Promise<unknown>): Response {
  const encoder = new TextEncoder();
  const controller = new AbortController();
  const abort = () => controller.abort();
  request.signal.addEventListener("abort", abort, { once: true });
  const body = new ReadableStream<Uint8Array>({
    async start(stream) {
      const send = (event: string, data: unknown) => {
        if (controller.signal.aborted) return;
        try { stream.enqueue(encoder.encode(sseFrame(event, data))); } catch { /* 流已关闭 */ }
      };
      try {
        const result = await work({
          signal: controller.signal,
          onStatus: (stage) => send("status", { stage }),
          onDelta: (delta) => send("delta", { text: delta }),
        });
        send("done", result);
      } catch (error) {
        if (!controller.signal.aborted) {
          const code = error instanceof DocumentError ? error.code : "database_failed";
          send("error", { code, message: errors[code][1] });
        }
      } finally {
        request.signal.removeEventListener("abort", abort);
        try { stream.close(); } catch { /* 已关闭 */ }
      }
    },
    cancel() { controller.abort(); },
  });
  return new Response(body, { headers: SSE_HEADERS });
}
