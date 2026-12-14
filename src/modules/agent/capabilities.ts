import type { DocumentView } from "../documents/types";
import type { AnswerResult } from "../qa/answer";
import { DOCUMENTS_LIST, QA_ANSWER } from "./router";
import type { AgentContext, Capability } from "./types";

// 「列出资料」：复用资料列表，把有权查看的文件整理成一段清单式回答。
export const listDocumentsCapability = (list: () => Promise<DocumentView[]>): Capability => ({
  name: DOCUMENTS_LIST,
  description: "列出当前有权查看的资料清单",
  async run(): Promise<AnswerResult> {
    const documents = await list();
    if (!documents.length) return { level: "l0", found: false, answer: null, citations: [] };
    const lines = documents.map((document, index) => `[${index + 1}] ${document.filename}`);
    return { level: "l0", found: true, answer: `当前共 ${documents.length} 份资料：\n${lines.join("\n")}`, citations: [] };
  },
});

// 「资料问答」：把现有「检索 + 归纳」包成一个能力，行为不变；执行逻辑仍由问答服务提供。
export const qaAnswerCapability = (ask: (context: AgentContext) => Promise<AnswerResult>): Capability => ({
  name: QA_ANSWER,
  description: "在已解析资料的正文里检索并归纳作答",
  run: ask,
});
