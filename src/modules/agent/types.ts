import type { AnswerResult } from "../qa/answer";
import type { BusinessQueryResult } from "../business/types";

// 结果原因码：把「空」拆成不同情形，前端据此给不同提示，避免一律「未找到」。
export type Reason = "found" | "no_match" | "no_permission" | "not_understood" | "need_clarify";

// 一轮历史会话，由服务端按会话解密后带回编排层。
// documentIds 是该轮助手回复引用的资料编号：发往外部模型前据此二次过滤，
// 资料被撤回外发许可后，旧对话里引用了该资料的内容不再随历史外发。
// serviceIds 是该轮业务取数涉及的服务编号：服务停用或撤权后，同样不再随历史外发。
export type Turn = {
  role: "user" | "assistant";
  content: string;
  documentIds?: readonly string[];
  serviceIds?: readonly string[];
};

// 一次提问的成本 / 可观测计数：模型调用次数、取数次数、引用条数，以及真实 Token 用量。
// 只作观测与成本预算用，不含问题正文或任何密文；落库复用 audit_events.metrics，不新增列。
export type QueryStats = {
  modelCalls: number;
  toolCalls: number;
  citations: number;
  promptTokens?: number;
  completionTokens?: number;
  cachedTokens?: number;
};

// 一次提问的最终结果 = 作答层结果 + 原因码；来源、计数与外发拦截标记由编排 / 服务层补上。
// business 是本轮业务只读取数的结构化结果（只含契约允许展示的字段），供画面出卡片。
export type AgentResult = AnswerResult & {
  reason: Reason;
  source?: string;
  stats?: QueryStats;
  externalBlocked?: boolean;
  business?: readonly BusinessQueryResult[];
};
