// 规则优先：命中明显的「列出资料」问法就交给资料清单能力，其余一律落到资料问答。
// 能力变多、问法长尾变多时再引入「模型选能力」（见落地计划的反转条件）。
export const DOCUMENTS_LIST = "documents.list";
export const QA_ANSWER = "qa.answer";

// 「资料 + 清单类词」与「清单类词 + 资料」两种语序；跨标点不匹配，避免把一句话里的其他分句误判。
const LIST_PATTERNS = [
  /(文件|资料|文档)\s*(清单|列表|名单)/,
  /(有哪些|有什么|哪些|列出|列一下|几份|几个|多少份|多少个)[^，。？；!?]{0,6}?(文件|资料|文档|pdf)/i,
];

export function route(question: string): string {
  return LIST_PATTERNS.some((pattern) => pattern.test(question.trim())) ? DOCUMENTS_LIST : QA_ANSWER;
}
