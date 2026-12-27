import type { DocumentView } from "../documents/types";
import { locatorText } from "../parsing/labels";
import type { LocatorType } from "../parsing/types";
import { documentMetaLine } from "./policy";
import { RESULT_LIMIT, type RetrievedChunk } from "./retrieval";

export const SNIPPET_MAX_CHARS = 300;

export type AnswerCitation = {
  documentId: string;
  filename: string;
  blockIndex: number;
  locatorType: LocatorType;
  locatorLabel: string | null;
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
  documentId: chunk.documentId, filename: chunk.filename, blockIndex: chunk.blockIndex,
  locatorType: chunk.locatorType, locatorLabel: chunk.locatorLabel, chunkIndex: chunk.chunkIndex, snippet: snippet(chunk.text),
});

// 引用列表只保留靠前的若干条，与展示上限一致。
export function citationsOf(chunks: readonly RetrievedChunk[]): AnswerCitation[] {
  return chunks.slice(0, RESULT_LIMIT).map(citationOf);
}

// L0：不打散原文，按「文件名 + 定位符（页/标题/段）」并列命中片段。
const fragmentsText = (citations: AnswerCitation[]) =>
  citations.map((item, index) => `[${index + 1}] ${item.filename} ${locatorText(item)}：${item.snippet}`).join("\n\n");

// 降级（模型不可用 / 超时）：不带整篇正文，只回「资料清单 + 命中片段」，绝不静默回「未找到」。
export function degradeText(documents: readonly DocumentView[], citations: AnswerCitation[]): string {
  const parts: string[] = [];
  if (documents.length) {
    parts.push(`当前资料（${documents.length} 份）：\n${documents.map((document) => `- ${documentMetaLine(document)}`).join("\n")}`);
  }
  if (citations.length) parts.push(`相关片段：\n${fragmentsText(citations)}`);
  return parts.join("\n\n");
}
