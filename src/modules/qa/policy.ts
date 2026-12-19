import type { Turn } from "../agent/types";
import type { DocumentView } from "../documents/types";
import { parseErrorReason, parseLabel } from "../parsing/labels";
import type { RetrievedChunk } from "./retrieval";

// 作答层：全库唯一一份作答口径。是非问句资料没写也给结论，开放问句如实说缺，
// 任何情况都不得编造。编排层与工具都不再各自定义「该怎么答」。
export const ANSWER_POLICY = [
  "你是企业资料问答助手。只能依据下方「资料清单」与「相关正文片段」作答，不得使用资料之外的知识，也不得编造。",
  "1. 资料清单只有元数据（文件名 / 类型 / 解析状态 / 页数），用来回答「有哪些资料」「解析失败的是哪些」「一共几份」这类问题。",
  "2. 需要正文细节时依据「相关正文片段」作答，并用 [序号] 标注依据。",
  "3. 是非问句（会不会 / 有没有 / 是不是）：资料未提及时也要给出明确结论（例如「资料中未见相关记录，判断为不具备 / 不存在」），并说明依据。",
  "4. 开放问句（多少 / 怎么 / 为什么）：资料没有相关内容时如实说明「资料里没有相关内容」，不要编造。",
  "5. 清单里标注「未获准外发」的资料只提供元数据（文件名 / 页数 / 解析状态），不得臆测、推断或编造其正文内容；如确需其正文，如实说明该资料未获准外发。",
].join("\n");

// 开放问句且资料确实没有时，作答层输出的统一说法。
export const NO_CONTENT = "资料里没有相关内容。";

// 编排层与模型约定的「再取一次数」标记：命中即整行只输出该标记 + 工具请求 JSON。
export const TOOL_SENTINEL = "[[tool]]";

// 工具在提示里的呈现：只列「名字 / 用途 / 参数」，不暴露实现。
export type ToolSpec = { name: string; description: string; args: string };

// 单份资料的元数据行：文件名 · 类型 · 解析状态（失败带原因）· 页数，不含正文。
// restricted=true 表示该资料未获准外发：只随清单外发元数据，追加标记提醒不得臆测其正文。
export function documentMetaLine(document: DocumentView, restricted = false): string {
  const type = document.documentType ? `${document.documentType} · ` : "";
  let line: string;
  if (document.parseStatus === "failed") {
    line = `${document.filename} · ${type}解析失败（${parseErrorReason(document.parseError, document.parseTotal) ?? "原因未知"}）`;
  } else if (document.parseStatus === "no_text") {
    line = `${document.filename} · ${type}未提取到正文（疑似扫描件）`;
  } else {
    const label = parseLabel(document.parseStatus);
    const pages = document.parseTotal > 0 ? `（${document.parseProgress}/${document.parseTotal} 页）` : "";
    line = `${document.filename} · ${type}${label}${pages}`;
  }
  return restricted ? `${line} · 未获准外发（仅元数据可见）` : line;
}

// 资料清单文本：每份一行元数据，不含正文，随问随带（小库固定开销）。
// 传入 restrictedIds 时对未获准外发的资料打标记，其余照常。
export function documentListText(documents: readonly DocumentView[], restrictedIds?: ReadonlySet<string>): string {
  return documents.map((document) => `- ${documentMetaLine(document, restrictedIds?.has(document.id) ?? false)}`).join("\n");
}

function chunkContext(chunks: readonly RetrievedChunk[]): string {
  return chunks
    .map((chunk, index) => `[${index + 1}] ${chunk.filename} 第${chunk.pageNumber}页\n${chunk.text.trim()}`)
    .join("\n\n");
}

// 工具目录文本：只列「有这个名字、传什么参、返回什么」，供模型按需取数。
export function toolCatalogText(catalog: readonly ToolSpec[]): string {
  return catalog.map((tool) => `- ${tool.name}：${tool.description}；参数 ${tool.args}`).join("\n");
}

// 组装统一提示：最近对话（若有）+ 资料清单 + 相关片段 + 已取到的工具数据 + 问题。
// 传入 tools 时附加「需要更多数据就输出一行标记」的约定，模型据此决定是否按需取数。
export function buildAnswerPrompt(input: {
  question: string;
  documents: readonly DocumentView[];
  chunks: readonly RetrievedChunk[];
  history?: readonly Turn[];
  tools?: readonly ToolSpec[];
  extra?: readonly string[];
  restrictedDocumentIds?: ReadonlySet<string>;
}): { system: string; user: string } {
  const { question, documents, chunks, history = [], tools, extra = [], restrictedDocumentIds } = input;
  const recent = history.slice(-4)
    .map((turn) => `${turn.role === "user" ? "问" : "答"}：${turn.content}`)
    .join("\n");
  const system = tools?.length
    ? `${ANSWER_POLICY}\n\n需要更多数据时，可以调用下面这些只返回数据的工具：\n${toolCatalogText(tools)}\n`
      + `若要取数，整条回复只输出一行：${TOOL_SENTINEL} {"name":"工具名","args":{...}}，不要输出其他内容；否则直接输出答案。`
    : ANSWER_POLICY;
  const sections = [
    recent ? `最近对话：\n${recent}` : "",
    `资料清单：\n${documents.length ? documentListText(documents, restrictedDocumentIds) : "（资料库为空）"}`,
    `相关正文片段：\n${chunks.length ? chunkContext(chunks) : "（无命中片段）"}`,
    ...extra,
  ].filter(Boolean);
  return { system, user: `${sections.join("\n\n")}\n\n问题：${question}` };
}
