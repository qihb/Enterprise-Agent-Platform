import type { AnswerResult } from "../qa/answer";

// 结果原因码：把「空」拆成不同情形，前端据此给不同提示，避免一律「未找到」。
export type Reason = "found" | "no_match" | "no_permission" | "not_understood" | "need_clarify";

// 一轮历史会话，由前端随请求带回；服务端不落库。
export type Turn = { role: "user" | "assistant"; content: string };

// 一次提问的上下文：问题、范围、历史会话，以及路由为能力填入的参数。
export type AgentContext = {
  question: string;
  documentId: string | null;
  history: readonly Turn[];
  params: Readonly<Record<string, unknown>>;
};

// 能力执行结果 = 现有答案格式 + 原因码；来源由编排层补上。
export type AgentResult = AnswerResult & { reason: Reason; source?: string };

// 能力：名字、说明、示例问法与执行入口。参数由路由填在上下文里。
export type Capability = {
  name: string;
  description: string;
  examples: readonly string[];
  run(context: AgentContext): Promise<AgentResult>;
};

// 路由决策：选中哪个能力、填入哪些参数，以及（结合历史会话）改写后的独立问题。rewrite 仅用于检索/执行，缺省即原问题。
export type RouteDecision = { capability: string; params: Record<string, unknown>; rewrite?: string };
