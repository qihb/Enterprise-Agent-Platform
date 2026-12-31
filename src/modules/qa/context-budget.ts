import type { ChatMessage } from "../../adapters/llm/types";
import type { Turn } from "../agent/types";
import type { DocumentView } from "../documents/types";
import { locatorText } from "../parsing/labels";
import { documentListText } from "./policy";
import type { RetrievedChunk } from "./retrieval";

// 轻量 Token 估算：中日韩等宽字符按 1 token，其余 ASCII 按 4 字符≈1 token。
// 不引入原生 / WASM 分词依赖，够用即可——预算只用于裁剪，不用于精确计费。
export function estimateTokens(text: string): number {
  if (!text) return 0;
  let wide = 0;
  let narrow = 0;
  for (const char of text) {
    if (char.codePointAt(0)! > 0x7f) wide += 1;
    else narrow += 1;
  }
  return wide + Math.ceil(narrow / 4);
}

// 分槽预算：按「稳定前缀在前、动态内容在后」为主，各动态槽位再设上限，超限自动裁剪。
export const TOKEN_BUDGET = {
  summary: 1200,
  history: 2400,
  chunks: 2400,
} as const;

// 可见资料超过阈值时清单降级为一行汇总，引导模型按需调用取数工具，避免清单随库增长而膨胀。
export const LIST_SUMMARY_THRESHOLD = 30;

// 按预算裁剪召回片段：片段已按相关度降序，从高到低累加，超预算即停；至少保留一条。
export function trimChunks(chunks: readonly RetrievedChunk[], budgetTokens: number): RetrievedChunk[] {
  const kept: RetrievedChunk[] = [];
  let used = 0;
  for (const chunk of chunks) {
    const cost = estimateTokens(chunk.text) + 24;
    if (kept.length && used + cost > budgetTokens) break;
    kept.push(chunk);
    used += cost;
  }
  return kept;
}

// 历史外发二次过滤：本轮一旦判定某些资料受限 / 禁外发，旧对话里引用了这些资料的轮次正文
// 就不再随历史发给外部模型。无引用信息（documentIds 缺省）的轮次保持不变，避免误伤存量历史。
// 业务侧同理：旧轮次涉及的服务若已停用 / 撤权（不在当前可用集合内），该轮正文不再外发。
export function filterHistoryByPermissions(
  turns: readonly Turn[],
  restrictedDocumentIds?: ReadonlySet<string>,
  usableServiceIds?: ReadonlySet<string>,
): Turn[] {
  const byDocument = Boolean(restrictedDocumentIds?.size);
  if (!byDocument && usableServiceIds === undefined) return [...turns];
  return turns.filter((turn) => {
    if (byDocument && turn.documentIds?.some((id) => restrictedDocumentIds!.has(id))) return false;
    if (usableServiceIds && turn.serviceIds?.some((id) => !usableServiceIds.has(id))) return false;
    return true;
  });
}

// 按预算裁剪历史：从最近往前保留，累计超预算即停；必要时丢弃开头以保持以 user 起始。
export function trimHistory(turns: readonly Turn[], budgetTokens: number): Turn[] {
  const kept: Turn[] = [];
  let used = 0;
  for (let index = turns.length - 1; index >= 0; index--) {
    const turn = turns[index]!;
    const cost = estimateTokens(turn.content) + 8;
    if (kept.length && used + cost > budgetTokens) break;
    kept.unshift(turn);
    used += cost;
  }
  // 历史首条若是 assistant，去掉它以保持「user 开头」的多轮结构。
  if (kept[0]?.role === "assistant") kept.shift();
  return kept;
}

// 本轮 user 正文：资料清单（超阈值降级）+ 预算内召回片段 + 当前问题。
// 清单是稳定前缀的一部分；召回片段只挂当前轮次，不重复进历史。
export function buildRoundUser(input: {
  question: string;
  documents: readonly DocumentView[];
  chunks: readonly RetrievedChunk[];
  restrictedDocumentIds?: ReadonlySet<string>;
}): string {
  const { question, documents, chunks, restrictedDocumentIds } = input;
  const list = documents.length
    ? documents.length > LIST_SUMMARY_THRESHOLD
      ? `共 ${documents.length} 份可见资料（清单较长已折叠）；需要明细时请调用 documents_list 工具查询。`
      : documentListText(documents, restrictedDocumentIds)
    : "（资料库为空）";
  const body = chunks.length
    ? chunks.map((chunk, index) => `[${index + 1}] ${chunk.filename} ${locatorText(chunk)}\n${chunk.text.trim()}`).join("\n\n")
    : "（无命中片段）";
  return `资料清单：\n${list}\n\n相关正文片段：\n${body}\n\n问题：${question}`;
}

// 装配标准多轮消息：稳定 system 前缀 → 可选会话摘要 → 历史 user/assistant → 本轮 user。
// 固定顺序与内容保证前缀稳定，便于命中模型的前缀缓存。
export function buildMessages(input: {
  policy: string;
  summary?: string | null;
  history?: readonly Turn[];
  question: string;
  documents: readonly DocumentView[];
  chunks: readonly RetrievedChunk[];
  restrictedDocumentIds?: ReadonlySet<string>;
}): ChatMessage[] {
  const messages: ChatMessage[] = [{ role: "system", content: input.policy }];
  const summary = input.summary?.trim();
  if (summary) messages.push({ role: "system", content: `会话摘要（较早对话的压缩，仅供参考）：\n${summary}` });
  for (const turn of input.history ?? []) messages.push({ role: turn.role, content: turn.content });
  messages.push({
    role: "user",
    content: buildRoundUser({
      question: input.question,
      documents: input.documents,
      chunks: input.chunks,
      restrictedDocumentIds: input.restrictedDocumentIds,
    }),
  });
  return messages;
}
