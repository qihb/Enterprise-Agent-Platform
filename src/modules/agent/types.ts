import type { AnswerResult } from "../qa/answer";

// 一次提问的上下文：问题正文，以及（可选）单份资料的限定范围。
export type AgentContext = { question: string; documentId: string | null };

// 能力：名字、给人看的说明，以及执行入口。执行结果统一为现有答案格式，
// 便于后续接入 MCP / 外部 API 时新增能力而不改接口返回结构。
export type Capability = {
  name: string;
  description: string;
  run(context: AgentContext): Promise<AnswerResult>;
};
