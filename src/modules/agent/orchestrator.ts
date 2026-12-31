import type { ChatMessage, LlmProvider, TokenUsage } from "../../adapters/llm/types";
import type { DocumentView } from "../documents/types";
import { citationsOf, degradeText, type AnswerResult } from "../qa/answer";
import { buildMessages, filterHistoryByPermissions, TOKEN_BUDGET, trimChunks, trimHistory } from "../qa/context-budget";
import { ANSWER_POLICY } from "../qa/policy";
import type { RetrievedChunk } from "../qa/retrieval";
import { createTools, runToolCall, TOOL_MAX_CALLS, toolDefinitions, type Tool } from "../qa/tools";
import type { BusinessQueryResult } from "../business/types";
import type { AgentResult, QueryStats, Reason, Turn } from "./types";

// 编排层的来源标识：统一入口不再区分「能力」，对外只报一个来源。
export const ASK_SOURCE = "agent.ask";
// 单次回答的输出上限：压制冗长复述，控制输出 Token 与等待时间。
export const ANSWER_MAX_TOKENS = 1024;

export type OrchestratorInput = {
  question: string;
  documentId: string | null;
  history: readonly Turn[];
  // 该会话的滚动摘要（较早对话的压缩），可选。
  summary?: string | null;
  // 未获准外发资料的命中片段：只随结果透出，不进模型上下文/提示。
  localChunks?: readonly RetrievedChunk[];
  // 未获准外发资料的编号集合：用于在清单里对其元数据打标记，并二次过滤历史。
  restrictedDocumentIds?: ReadonlySet<string>;
  // 当前员工仍可用的业务服务编号集合：服务停用 / 撤权后，历史轮次不再随新提问外发。
  usableServiceIds?: ReadonlySet<string>;
  // 客户端中止信号与流式增量回调（由接口层透传）。
  signal?: AbortSignal;
  onDelta?: (delta: string) => void;
};

export type OrchestratorDeps = {
  listDocuments: () => Promise<DocumentView[]>;
  retrieve: (question: string) => Promise<RetrievedChunk[]>;
  search: (input: { query: string; filename?: string }) => Promise<RetrievedChunk[]>;
  read: (input: { documentId: string; blockIndex: number }) => Promise<string | null>;
  llm: LlmProvider | null;
  // 业务只读工具（按当前员工可用操作组装）；缺省表示该能力关闭，模型看不到任何业务操作。
  businessTools?: readonly Tool[];
  // 业务取数的结构化结果收集器；缺省表示本轮无业务取数。
  businessResults?: () => readonly BusinessQueryResult[];
};

// 编排层：先取「资料清单（元数据）」，再取「相关正文片段」，按预算装配标准多轮消息交给模型。
// 模型返回原生 tool_calls 时以 assistant(tool_calls) + tool(result) 增量追加消息并继续下一轮（最多两轮），
// 不再重拼前文；最终回答以流式逐段输出并透传客户端中止信号。
export async function orchestrate(input: OrchestratorInput, deps: OrchestratorDeps): Promise<AgentResult> {
  const all = await deps.listDocuments();
  const documents = input.documentId === null ? all : all.filter((document) => document.id === input.documentId);
  const chunks = await deps.retrieve(input.question);
  const citations = citationsOf(chunks);
  const localCitations = citationsOf(input.localChunks ?? []);
  const restricted = input.restrictedDocumentIds;
  // 业务只读工具：按当前员工可用操作组装，与资料工具同场声明，模型只看得到白名单内的只读操作。
  const businessTools = deps.businessTools ?? [];
  const business = () => deps.businessResults?.() ?? [];

  // 无模型（降级）或确无可依据材料：直接给「清单 + 片段」，不调用模型、不暴露工具协议。
  // 有业务只读工具时不算「无材料」：否则纯业务提问（资料库无命中）会被降级吞掉。
  const noMaterial = documents.length === 0 && citations.length === 0 && businessTools.length === 0;
  if (!deps.llm || noMaterial) {
    const found = documents.length > 0 || citations.length > 0;
    const stats: QueryStats = { modelCalls: 0, toolCalls: 0, citations: citations.length };
    const result: AnswerResult = {
      level: "l0",
      found,
      answer: found ? degradeText(documents, citations) : null,
      citations,
      localCitations,
    };
    return { ...result, reason: found ? "found" : "no_match", source: ASK_SOURCE, stats, business: business() };
  }

  // 单文档问答时，工具也只能看见该份资料，避免越出会话范围；业务工具按契约独立声明。
  const tools: Tool[] = [...createTools({ listDocuments: async () => documents, search: deps.search, read: deps.read }), ...businessTools];
  const definitions = toolDefinitions(tools);
  // 历史先按当前外发权限二次过滤，再按预算裁剪，保持「user 开头」的多轮结构。
  const history = trimHistory(filterHistoryByPermissions(input.history, restricted, input.usableServiceIds), TOKEN_BUDGET.history);
  const externalChunks = trimChunks(chunks, TOKEN_BUDGET.chunks);

  let messages: ChatMessage[] = buildMessages({
    policy: ANSWER_POLICY,
    summary: input.summary,
    history,
    question: input.question,
    documents,
    chunks: externalChunks,
    restrictedDocumentIds: restricted,
  });

  let modelCalls = 0;
  let toolCalls = 0;
  let answer: string | null = null;
  const usage: TokenUsage = { promptTokens: 0, completionTokens: 0, cachedTokens: 0 };
  let hasUsage = false;

  for (let round = 0; round <= TOOL_MAX_CALLS; round++) {
    const reply = await deps.llm.complete(messages, {
      tools: definitions,
      maxTokens: ANSWER_MAX_TOKENS,
      signal: input.signal,
      onDelta: input.onDelta,
    });
    modelCalls += 1;
    if (reply.usage) {
      hasUsage = true;
      usage.promptTokens += reply.usage.promptTokens;
      usage.completionTokens += reply.usage.completionTokens;
      usage.cachedTokens += reply.usage.cachedTokens;
    }
    if (!reply.toolCalls.length) {
      answer = reply.content;
      break;
    }
    // 已达取数上限仍只要数：跳出收敛为清单 + 片段，不让内部协议泄漏给用户。
    if (round === TOOL_MAX_CALLS) break;
    messages = [...messages, { role: "assistant", content: reply.content || null, tool_calls: reply.toolCalls }];
    for (const call of reply.toolCalls) {
      const output = await runToolCall(tools, {
        id: call.id, name: call.function.name, arguments: call.function.arguments,
      });
      toolCalls += 1;
      messages.push({ role: "tool", content: output, tool_call_id: call.id });
    }
  }

  const stats: QueryStats = { modelCalls, toolCalls, citations: citations.length };
  if (hasUsage) {
    stats.promptTokens = usage.promptTokens;
    stats.completionTokens = usage.completionTokens;
    stats.cachedTokens = usage.cachedTokens;
  }

  // 取数达上限仍未收敛：给「清单 + 片段」兜底，绝不把 tool_calls 暴露给用户。
  if (answer === null) {
    const result: AnswerResult = { level: "l0", found: true, answer: degradeText(documents, citations), citations, localCitations };
    return { ...result, reason: "found", source: ASK_SOURCE, stats, business: business() };
  }

  const reason: Reason = answer ? "found" : "no_match";
  const result: AnswerResult = { level: "l1", found: Boolean(answer), answer: answer || null, citations, localCitations };
  return { ...result, reason, source: ASK_SOURCE, stats, business: business() };
}
