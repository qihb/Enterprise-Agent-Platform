import type { LlmProvider } from "../../adapters/llm/types";
import type { Turn } from "../agent/types";

// 单个会话摘要点之后未压缩消息超过阈值时，压缩为下一条滚动摘要，长聊上下文保持恒定。
export const SUMMARIZE_THRESHOLD = 8;
// 压缩时末尾保留最近若干条给历史窗口，避免同一段内容既进摘要又进历史、白占预算。
export const SUMMARIZE_KEEP_RECENT = 8;
const SUMMARY_MAX_TOKENS = 400;
const SUMMARY_MAX_CHARS = 1200;

const summaryPolicy = [
  "你是会话压缩助手。把「较早对话」压缩成一段简短摘要，供后续追问参考：",
  "保留用户问过什么、得到过哪些结论与关键数据；去掉寒暄与重复。",
  "若已给出「已有摘要」，请在其基础上合并更新，不要丢掉其中仍然有效的结论。",
  "不要编造对话中没有的信息，不要输出原文列表，只输出摘要正文。",
].join("\n");

function render(history: readonly Turn[]): string {
  return history.map((turn) => `${turn.role === "user" ? "用户" : "助手"}：${turn.content.trim()}`).join("\n");
}

// 从「未压缩消息」中挑出本次可压缩的较早部分：末尾最近若干条留给历史窗口。
export function compressiblePending<T>(pending: readonly T[]): readonly T[] {
  const keep = Math.min(SUMMARIZE_KEEP_RECENT, pending.length);
  return pending.slice(0, pending.length - keep);
}

// 生成滚动摘要正文；无模型或无可压缩内容时返回 null（不落库）。
// 带上一条摘要时把新旧内容合并，避免会话越长、越早的内容被丢掉。
export async function summarizeTurns(input: {
  history: readonly Turn[];
  previousSummary?: string | null;
  llm: LlmProvider | null;
  signal?: AbortSignal;
}): Promise<string | null> {
  if (!input.llm || input.history.length === 0) return null;
  const previous = input.previousSummary?.trim();
  const body = previous
    ? `已有摘要：\n${previous}\n\n较早对话：\n${render(input.history)}`
    : `较早对话：\n${render(input.history)}`;
  try {
    const reply = await input.llm.complete(
      [
        { role: "system", content: summaryPolicy },
        { role: "user", content: body },
      ],
      { maxTokens: SUMMARY_MAX_TOKENS, signal: input.signal },
    );
    const text = [...reply.content.trim()].slice(0, SUMMARY_MAX_CHARS).join("").trim();
    return text || null;
  } catch {
    // 摘要失败不影响问答主流程，下次再补。
    return null;
  }
}
