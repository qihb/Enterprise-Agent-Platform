import type { AnswerResult } from "../qa/answer";

// 结果原因码：把「空」拆成不同情形，前端据此给不同提示，避免一律「未找到」。
export type Reason = "found" | "no_match" | "no_permission" | "not_understood" | "need_clarify";

// 一轮历史会话，由前端随请求带回；服务端不落库。
export type Turn = { role: "user" | "assistant"; content: string };

// 一次提问的成本/可观测计数：模型调用次数、取数次数、引用条数。
// 只作观测与成本预算用，不含问题正文或任何密文；落库仍复用 audit_events，不新增列。
export type QueryStats = { modelCalls: number; toolCalls: number; citations: number };

// 一次提问的最终结果 = 作答层结果 + 原因码；来源、计数与外发拦截标记由编排/服务层补上。
export type AgentResult = AnswerResult & {
  reason: Reason;
  source?: string;
  stats?: QueryStats;
  externalBlocked?: boolean;
};
