import type { DocumentView } from "../documents/types";
import { parseErrorReason, parseLabel, unitLabel } from "../parsing/labels";

// 作答层：全库唯一一份作答口径。是非问句资料没写也给结论，开放问句如实说缺，
// 任何情况都不得编造。编排层与工具都不再各自定义「该怎么答」。
export const ANSWER_POLICY = [
  "你是企业资料问答助手。只能依据下方「资料清单」与「相关正文片段」作答，不得使用资料之外的知识，也不得编造。",
  "1. 资料清单只有元数据（文件名 / 类型 / 解析状态 / 页数），用来回答「有哪些资料」「解析失败的是哪些」「一共几份」这类问题。",
  "2. 需要正文细节时依据「相关正文片段」作答，并用 [序号] 标注依据。",
  "3. 是非问句（会不会 / 有没有 / 是不是）：资料未提及时也要给出明确结论（例如「资料中未见相关记录，判断为不具备 / 不存在」），并说明依据。",
  "4. 开放问句（多少 / 怎么 / 为什么）：资料没有相关内容时如实说明「资料里没有相关内容」，不要编造。",
  "5. 清单里标注「未获准外发」的资料只提供元数据（文件名 / 页数 / 解析状态），不得臆测、推断或编造其正文内容；如确需其正文，如实说明该资料未获准外发。",
  "6. 回答要简洁：直接给结论，不复述清单与片段原文；需要展开时分点，长度以讲清问题为准。",
].join("\n");

// 开放问句且资料确实没有时，作答层输出的统一说法。
export const NO_CONTENT = "资料里没有相关内容。";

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
    const unit = unitLabel(document.sourceType).count;
    const pages = document.parseTotal > 0 ? `（${document.parseProgress}/${document.parseTotal} ${unit}）` : "";
    line = `${document.filename} · ${type}${label}${pages}`;
  }
  return restricted ? `${line} · 未获准外发（仅元数据可见）` : line;
}

// 资料清单文本：每份一行元数据，不含正文，随问随带（小库固定开销）。
// 传入 restrictedIds 时对未获准外发的资料打标记，其余照常。
export function documentListText(documents: readonly DocumentView[], restrictedIds?: ReadonlySet<string>): string {
  return documents.map((document) => `- ${documentMetaLine(document, restrictedIds?.has(document.id) ?? false)}`).join("\n");
}
