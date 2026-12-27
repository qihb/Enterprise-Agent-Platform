import type { LlmProvider } from "../../adapters/llm/types";
import type { Turn } from "../agent/types";

// 追问改写与话题门控：结合最近对话把含代词的追问改写成独立检索词，并判断是否切换了新话题。
export type RewriteResult = { query: string; newTopic: boolean };

const REWRITE_MAX_TOKENS = 150;
// 最近若干轮对话参与改写，避免把整段历史塞给小模型。
const REWRITE_HISTORY_TURNS = 6;

const rewritePolicy = [
  "你是检索词改写助手。结合「最近对话」把用户的最新问题改写成一个可以独立检索的问题：",
  "补全其中的代词与省略（如「那第二份呢」「它的上限是多少」）。",
  "若最新问题与最近对话主题无关（切换到了新话题），把 newTopic 记为 true。",
  '只输出 JSON，不要多余文字：{"query":"改写后的独立问题","newTopic":false}',
].join("\n");

function renderHistory(history: readonly Turn[]): string {
  return history.slice(-REWRITE_HISTORY_TURNS)
    .map((turn) => `${turn.role === "user" ? "用户" : "助手"}：${turn.content.trim()}`)
    .join("\n");
}

// 解析模型输出：宽容对待多余包裹，取其中的 JSON 对象；解析失败即视为未改写。
function parseRewrite(text: string): RewriteResult | null {
  const start = text.indexOf("{");
  const end = text.lastIndexOf("}");
  if (start < 0 || end <= start) return null;
  try {
    const parsed = JSON.parse(text.slice(start, end + 1)) as { query?: unknown; newTopic?: unknown };
    const query = typeof parsed.query === "string" ? parsed.query.trim() : "";
    if (!query) return null;
    return { query, newTopic: parsed.newTopic === true };
  } catch {
    return null;
  }
}

// 首次提问（无历史）：沿用原问题，视为新话题，轻装上阵。
// 有历史却没有辅助模型、改写失败或超时：沿用原问题，但保留历史上下文，不因一次抖动丢掉整段对话。
export async function rewriteQuestion(input: {
  question: string;
  history: readonly Turn[];
  llm: LlmProvider | null;
  signal?: AbortSignal;
}): Promise<RewriteResult> {
  if (input.history.length === 0) return { query: input.question, newTopic: true };
  const keepHistory: RewriteResult = { query: input.question, newTopic: false };
  if (!input.llm) return keepHistory;
  try {
    const reply = await input.llm.complete(
      [
        { role: "system", content: rewritePolicy },
        { role: "user", content: `最近对话：\n${renderHistory(input.history)}\n\n最新问题：${input.question}` },
      ],
      { maxTokens: REWRITE_MAX_TOKENS, signal: input.signal },
    );
    return parseRewrite(reply.content) ?? keepHistory;
  } catch {
    // 改写失败或超时绝不阻断问答，回退原问题并保留历史。
    return keepHistory;
  }
}
