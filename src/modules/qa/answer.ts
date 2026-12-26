import type { DocumentView } from "../documents/types";
import { documentMetaLine } from "./policy";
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

export const citationOf = (chunk: RetrievedChunk): AnswerCitation => ({
  documentId: chunk.documentId, filename: chunk.filename, pageNumber: chunk.pageNumber,
  chunkIndex: chunk.chunkIndex, snippet: snippet(chunk.text),
});

// 引用列表只保留靠前的若干条，与展示上限一致。
export function citationsOf(chunks: readonly RetrievedChunk[]): AnswerCitation[] {
  return chunks.slice(0, RESULT_LIMIT).map(citationOf);
}

// L0：不打散原文，按「文件名 + 页」并列命中片段。
const fragmentsText = (citations: AnswerCitation[]) =>
  citations.map((item, index) => `[${index + 1}] ${item.filename} 第${item.pageNumber}页：${item.snippet}`).join("\n\n");

// 降级（模型不可用 / 超时）：不带整篇正文，只回「资料清单 + 命中片段」，绝不静默回「未找到」。
export function degradeText(documents: readonly DocumentView[], citations: AnswerCitation[]): string {
  const parts: string[] = [];
  if (documents.length) {
    parts.push(`当前资料（${documents.length} 份）：\n${documents.map((document) => `- ${documentMetaLine(document)}`).join("\n")}`);
  }
  if (citations.length) parts.push(`相关片段：\n${fragmentsText(citations)}`);
  return parts.join("\n\n");
}
