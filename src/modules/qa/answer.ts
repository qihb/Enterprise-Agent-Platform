import { DocumentError } from "../documents/errors";
import type { ChatMessage, LlmProvider } from "../../adapters/llm/types";
import type { Turn } from "../agent/types";
import { RRF_K, RESULT_LIMIT, type RetrievedChunk } from "./retrieval";

// 双路召回都在头名命中时的 RRF 分（1/(k+1) 两次）；达到即视为高置信，直接回片段（L0）。
export const L0_MIN_SCORE = 2 / (RRF_K + 1);
export const SNIPPET_MAX_CHARS = 300;
// 模型在资料不足时必须原样输出该标记，用于判定「未找到」。
export const NOT_FOUND = "未找到";

export type AnswerCitation = {
  documentId: string;
  filename: string;
  pageNumber: number;
  chunkIndex: number;
  snippet: string;
};

export type AnswerResult = {
  level: "l0" | "l1";
  found: boolean;
  answer: string | null;
  citations: AnswerCitation[];
};

function snippet(text: string) {
  const flat = text.trim().replace(/\s+/g, " ");
  return [...flat].length > SNIPPET_MAX_CHARS ? `${[...flat].slice(0, SNIPPET_MAX_CHARS).join("")}…` : flat;
}

const citationOf = (chunk: RetrievedChunk): AnswerCitation => ({
  documentId: chunk.documentId, filename: chunk.filename, pageNumber: chunk.pageNumber,
  chunkIndex: chunk.chunkIndex, snippet: snippet(chunk.text),
});

// L0：不打散原文，按「文件名 + 页」并列命中片段。
const fragmentsText = (citations: AnswerCitation[]) =>
  citations.map((item, index) => `[${index + 1}] ${item.filename} 第${item.pageNumber}页：${item.snippet}`).join("\n\n");

// 组装给 LLM 的提示：最近对话（若有）+ 上下文逐条编号并标注出处，明确限定只能依据资料作答。
export function buildPrompt(question: string, chunks: RetrievedChunk[], history: readonly Turn[] = []) {
  const context = chunks
    .map((chunk, index) => `[${index + 1}] ${chunk.filename} 第${chunk.pageNumber}页\n${chunk.text.trim()}`)
    .join("\n\n");
  const recent = history.slice(-4)
    .map((turn) => `${turn.role === "user" ? "问" : "答"}：${turn.content}`)
    .join("\n");
  const historyBlock = recent ? `最近对话：\n${recent}\n\n` : "";
  return {
    system: "你是企业资料问答助手。只能依据提供的资料片段作答，不得编造或使用资料之外的知识。"
      + `回答时用 [序号] 标注依据；若资料不足以回答，只输出「${NOT_FOUND}」，不要补充其他内容。`,
    user: `${historyBlock}资料片段：\n${context}\n\n问题：${question}`,
  };
}

// 分级生成：命中不足直接「未找到」；高置信或未配置 LLM 时返回原文片段（L0），否则调 LLM 归纳（L1）。
export async function answer(
  input: { question: string; chunks: RetrievedChunk[]; history?: readonly Turn[] },
  llm: LlmProvider | null,
): Promise<AnswerResult> {
  const question = input.question.trim();
  const chunks = input.chunks.slice(0, RESULT_LIMIT);
  if (!question || !chunks.length) return { level: "l0", found: false, answer: null, citations: [] };

  const citations = chunks.map(citationOf);
  if (!llm || chunks[0].score >= L0_MIN_SCORE) {
    return { level: "l0", found: true, answer: fragmentsText(citations), citations };
  }

  const prompt = buildPrompt(question, chunks, input.history ?? []);
  const messages: ChatMessage[] = [
    { role: "system", content: prompt.system },
    { role: "user", content: prompt.user },
  ];
  const text = await llm.complete(messages).catch(() => { throw new DocumentError("llm_failed"); });
  if (text === NOT_FOUND || text.startsWith(NOT_FOUND)) {
    return { level: "l1", found: false, answer: null, citations: [] };
  }
  return { level: "l1", found: true, answer: text, citations };
}
