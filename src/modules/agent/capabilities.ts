import type { DocumentView } from "../documents/types";
import { parseErrorReason, parseLabel } from "../parsing/labels";
import type { ParseStatus } from "../parsing/types";
import { CLARIFY, DOCUMENTS_LIST, DOCUMENTS_QUERY, QA_ANSWER } from "./names";
import type { AgentContext, AgentResult, Capability, Reason } from "./types";

const empty = (reason: Reason): AgentResult => ({ level: "l0", found: false, answer: null, citations: [], reason });

// 「列出资料」：只回文件名与总份数，对应「我有哪些资料」这类清单问法。
export const listDocumentsCapability = (list: () => Promise<DocumentView[]>): Capability => ({
  name: DOCUMENTS_LIST,
  description: "列出当前有权查看的资料清单（文件名 + 总份数）",
  examples: ["我有哪些资料", "文件列表", "现在有几份资料"],
  async run(): Promise<AgentResult> {
    const documents = await list();
    if (!documents.length) return empty("no_match");
    const lines = documents.map((document, index) => `[${index + 1}] ${document.filename}`);
    return { level: "l0", found: true, answer: `当前共 ${documents.length} 份资料：\n${lines.join("\n")}`, citations: [], reason: "found" };
  },
});

// 解析状态筛选值：覆盖「只列成功的」与口语化的「没解析成功 / 解析失败了」。
type QueryStatus = "all" | "succeeded" | "unfinished" | "failed" | "no_text" | "partial" | "pending";
const STATUS_FILTERS: Record<QueryStatus, (status: ParseStatus | null) => boolean> = {
  all: () => true,
  succeeded: (status) => status === "succeeded",
  unfinished: (status) => status !== null && status !== "succeeded" && status !== "queued" && status !== "running",
  failed: (status) => status === "failed",
  no_text: (status) => status === "no_text",
  partial: (status) => status === "partial",
  pending: (status) => status === null || status === "queued" || status === "running",
};
const STATUS_TEXT: Record<QueryStatus, string> = {
  all: "全部", succeeded: "解析完成", unfinished: "未成功解析", failed: "解析失败",
  no_text: "未提取到正文", partial: "部分提取", pending: "尚未解析",
};

function queryStatus(value: unknown): QueryStatus {
  return typeof value === "string" && value in STATUS_FILTERS ? value as QueryStatus : "all";
}

// 单份资料的解析状态说明，复用列表页的文案口径（失败带具体原因，超限带实际页数）。
function statusDetail(document: DocumentView) {
  if (document.parseStatus === "failed") {
    return `解析失败 · ${parseErrorReason(document.parseError, document.parseTotal) ?? "原因未知"}`;
  }
  if (document.parseStatus === "no_text") return "未提取到正文 · 疑似扫描件";
  const label = parseLabel(document.parseStatus);
  return document.parseTotal > 0 ? `${label}（${document.parseProgress}/${document.parseTotal} 页）` : label;
}

// 「资料查询」：按解析状态过滤资料；「哪些文件正常解析了」「解析状态怎么样」走这里。
// 追问指代（如「那第二份呢」）被改写成含文件名的完整问题后，这里再按文件名收窄到具体资料。
export const queryDocumentsCapability = (list: () => Promise<DocumentView[]>): Capability => ({
  name: DOCUMENTS_QUERY,
  description: "按解析状态查询资料：status=succeeded 只列解析完成的；unfinished 只列未成功解析的；"
    + "failed 只列解析失败的；no_text 只列未提取到正文的；pending 只列尚未解析或进行中的；all（默认）列全部并逐条标状态；"
    + "name=文件名关键词，只列文件名包含该关键词的资料",
  examples: ["哪些文件正常解析了", "有哪些文件没解析成功", "哪个文件解析失败了", "解析状态怎么样"],
  async run({ question, params }): Promise<AgentResult> {
    const status = queryStatus(params.status);
    const documents = await list();
    // 收窄范围：优先用路由显式给的 name，否则从（已改写）问题里找出提到的文件名。
    const named = typeof params.name === "string" ? params.name.trim() : "";
    const scope = named || documents.find((document) => question.includes(document.filename))?.filename || "";
    const matched = documents.filter((document) =>
      (!scope || document.filename.includes(scope)) && STATUS_FILTERS[status](document.parseStatus));
    if (!matched.length) return empty("no_match");
    const title = scope
      ? `匹配「${scope}」的资料共 ${matched.length} 份：`
      : status === "all"
        ? `当前共 ${documents.length} 份资料：`
        : `「${STATUS_TEXT[status]}」的资料共 ${matched.length} 份：`;
    const lines = matched.map((document, index) => `[${index + 1}] ${document.filename} · ${statusDetail(document)}`);
    return { level: "l0", found: true, answer: `${title}\n${lines.join("\n")}`, citations: [], reason: "found" };
  },
});

// 「资料问答」：把现有「检索 + 归纳」包成一个能力，行为不变；执行逻辑仍由问答服务提供。
export const qaAnswerCapability = (ask: (context: AgentContext) => Promise<AgentResult>): Capability => ({
  name: QA_ANSWER,
  description: "在已解析资料的正文里检索并归纳作答",
  examples: ["报销制度怎么走", "员工体检怎么安排", "总结第 3 页内容"],
  run: ask,
});

// 「澄清」：无法判定意图时的兜底，反问一句并给出示例问法，不硬答。
export const clarifyCapability = (): Capability => ({
  name: CLARIFY,
  description: "当无法判断用户想问什么时，反问澄清",
  examples: [],
  async run(): Promise<AgentResult> {
    return {
      level: "l0", found: false,
      answer: "我还没太理解你的问题。可以试着这样问：\n- 我有哪些资料\n- 哪些文件正常解析了\n- 报销制度怎么走",
      citations: [], reason: "need_clarify",
    };
  },
});
