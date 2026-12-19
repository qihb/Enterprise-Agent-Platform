import type { ChatMessage, LlmProvider } from "../../adapters/llm/types";
import { DocumentError } from "../documents/errors";
import type { DocumentView } from "../documents/types";
import type { Turn } from "../agent/types";
import { buildAnswerPrompt, documentMetaLine, type ToolSpec } from "./policy";
import { RESULT_LIMIT, type RetrievedChunk } from "./retrieval";

export const SNIPPET_MAX_CHARS = 300;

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
  // 未获准外发资料的命中片段：只在本地展示，绝不进入模型上下文。
  localCitations: AnswerCitation[];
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

// 降级（模型不可用 / 超时）：不带整篇正文，只回「资料清单 + 命中片段」，绝不静默回「未找到」。
function degradeText(documents: readonly DocumentView[], citations: AnswerCitation[]) {
  const parts: string[] = [];
  if (documents.length) {
    parts.push(`当前资料（${documents.length} 份）：\n${documents.map((document) => `- ${documentMetaLine(document)}`).join("\n")}`);
  }
  if (citations.length) parts.push(`相关片段：\n${fragmentsText(citations)}`);
  return parts.join("\n\n");
}

// 统一作答：编排层已取好「资料清单 + 相关片段」，这里一次性归纳，口径只在这一处。
// 有模型 → L1 归纳作答；无模型（降级）→ L0 原样列出清单与片段。
// localChunks 是未获准外发资料的命中片段，只回填为 localCitations，绝不写进提示。
export async function answer(
  input: {
    question: string; documents: readonly DocumentView[]; chunks: readonly RetrievedChunk[]; history?: readonly Turn[];
    tools?: readonly ToolSpec[]; extra?: readonly string[];
    localChunks?: readonly RetrievedChunk[]; restrictedDocumentIds?: ReadonlySet<string>;
  },
  llm: LlmProvider | null,
): Promise<AnswerResult> {
  const question = input.question.trim();
  const chunks = input.chunks.slice(0, RESULT_LIMIT);
  // 未获准外发的片段只在本地透出，无论有无模型都不进模型上下文。
  const localCitations = (input.localChunks ?? []).slice(0, RESULT_LIMIT).map(citationOf);
  if (!question) return { level: "l0", found: false, answer: null, citations: [], localCitations: [] };

  const citations = chunks.map(citationOf);
  // 资料清单或召回片段全空：库里没有任何可用材料，如实「未找到」。
  if (!input.documents.length && !citations.length && !localCitations.length) {
    return { level: "l0", found: false, answer: null, citations: [], localCitations: [] };
  }
  if (!llm) return { level: "l0", found: true, answer: degradeText(input.documents, citations), citations, localCitations };

  const prompt = buildAnswerPrompt({
    question, documents: input.documents, chunks, history: input.history ?? [],
    tools: input.tools, extra: input.extra ?? [], restrictedDocumentIds: input.restrictedDocumentIds,
  });
  const messages: ChatMessage[] = [
    { role: "system", content: prompt.system },
    { role: "user", content: prompt.user },
  ];
  const text = (await llm.complete(messages).catch(() => { throw new DocumentError("llm_failed"); })).trim();
  if (!text) return { level: "l1", found: false, answer: null, citations, localCitations };
  return { level: "l1", found: true, answer: text, citations, localCitations };
}
