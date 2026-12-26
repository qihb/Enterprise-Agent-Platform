import type { LlmProvider } from "../../adapters/llm/types";
import type { Turn } from "../agent/types";

// 单个会话摘要点之后未压缩消息超过阈值时，压缩为下一条滚动摘要，长聊上下文保持恒定。
export const SUMMARIZE_THRESHOLD = 8;
const SUMMARY_MAX_TOKENS = 400;
const SUMMARY_MAX_CHARS = 1200;

const summaryPolicy = [
  "你是会话压缩助手。把「较早对话」压缩成一段简短摘要，供后续追问参考：",
  "保留用户问过什么、得到过哪些结论与关键数据；去掉寒暄与重复。",
  "不要编造对话中没有的信息，不要输出原文列表，只输出摘要正文。",
].join("\n");

function render(history: readonly Turn[]): string {
  return history.map((turn) => `${turn.role === "user" ? "用户" : "助手"}：${turn.content.trim()}`).join("\n");
}

// 生成滚动摘要正文；无模型或无可压缩内容时返回 null（不落库）。
export async function summarizeTurns(input: {
  history: readonly Turn[];
  llm: LlmProvider | null;
  signal?: AbortSignal;
}): Promise<string | null> {
  if (!input.llm || input.history.length === 0) return null;
  try {
    const reply = await input.llm.complete(
      [
        { role: "system", content: summaryPolicy },
        { role: "user", content: `较早对话：\n${render(input.history)}` },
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
