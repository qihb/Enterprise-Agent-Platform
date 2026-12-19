import type { LlmProvider } from "../../adapters/llm/types";
import type { DocumentView } from "../documents/types";
import { answer, type AnswerResult } from "../qa/answer";
import type { RetrievedChunk } from "../qa/retrieval";
import { createTools, executeTool, parseToolCall, TOOL_MAX_CALLS } from "../qa/tools";
import type { AgentResult, Reason, Turn } from "./types";

// 编排层的来源标识：统一入口不再区分「能力」，对外只报一个来源。
export const ASK_SOURCE = "agent.ask";

export type OrchestratorInput = {
  question: string;
  documentId: string | null;
  history: readonly Turn[];
  // 未获准外发资料的命中片段：只随结果透出，不进模型上下文/提示。
  localChunks?: readonly RetrievedChunk[];
  // 未获准外发资料的编号集合：用于在清单里对其元数据打标记。
  restrictedDocumentIds?: ReadonlySet<string>;
};

export type OrchestratorDeps = {
  listDocuments: () => Promise<DocumentView[]>;
  retrieve: (question: string) => Promise<RetrievedChunk[]>;
  search: (input: { query: string; filename?: string }) => Promise<RetrievedChunk[]>;
  read: (input: { documentId: string; pageNumber: number }) => Promise<string | null>;
  llm: LlmProvider | null;
};

// 编排层：先取「资料清单（元数据）」，再取「相关正文片段」，交给作答层归纳。
// 默认一次作答；模型认为材料不足时可再按需取数（只返回数据），最多两轮，绝不把整篇文档塞进上下文。
// 不选「能力」，所以换任何问法都不新增代码；问法如何变化，走的都是同一条路、同一份口径。
export async function orchestrate(input: OrchestratorInput, deps: OrchestratorDeps): Promise<AgentResult> {
  const all = await deps.listDocuments();
  const documents = input.documentId === null ? all : all.filter((document) => document.id === input.documentId);
  const chunks = await deps.retrieve(input.question);
  // 单文档问答时，工具也只能看见该份资料，避免越出会话范围。
  const tools = createTools({ listDocuments: async () => documents, search: deps.search, read: deps.read });
  const base = {
    question: input.question, documents, chunks, history: input.history,
    localChunks: input.localChunks ?? [], restrictedDocumentIds: input.restrictedDocumentIds,
  };

  // 无模型（降级）时不开放取数：直接给「清单 + 片段」，不暴露工具协议。
  const extra: string[] = [];
  let result: AnswerResult = await answer({ ...base, tools: deps.llm ? tools : undefined, extra }, deps.llm);
  // 计数只作观测：作答层只有在「有模型且确有可依据材料」时才会真正调用模型。
  const countsModel = Boolean(deps.llm) && (documents.length > 0 || chunks.length > 0);
  let modelCalls = countsModel ? 1 : 0;
  let toolCalls = 0;

  for (let used = 0; used < TOOL_MAX_CALLS; used++) {
    const call = parseToolCall(result.answer);
    if (!call) break;
    extra.push(`已取数（${call.name}）：\n${await executeTool(tools, call)}`);
    toolCalls += 1;
    result = await answer({ ...base, tools, extra }, deps.llm);
    if (countsModel) modelCalls += 1;
  }

  // 取数已达上限而模型仍只要数：收敛为「清单 + 片段」，不让内部标记泄漏给用户。
  if (parseToolCall(result.answer)) result = await answer({ ...base, extra }, null);

  const reason: Reason = result.found ? "found" : "no_match";
  return {
    ...result, reason, source: ASK_SOURCE,
    stats: { modelCalls, toolCalls, citations: result.citations.length },
  };
}
