import { randomUUID } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import type { ChatMessage, CompletionResult, ToolCall } from "../../adapters/llm/types";
import type { DocumentView } from "../documents/types";
import type { RetrievedChunk } from "../qa/retrieval";

const modulePath = "./orchestrator";
const view = (filename: string, extra: Partial<DocumentView> = {}): DocumentView => ({
  id: randomUUID(), filename, sizeBytes: 100, createdAt: "2026-12-13T00:00:00.000Z",
  status: "stored", cleanupPending: false, documentType: null, sourceType: "pdf",
  parseStatus: "succeeded", parseProgress: 2, parseTotal: 2, parseError: null, ...extra,
});
const chunk = (documentId: string, filename: string): RetrievedChunk => ({
  documentId, filename, blockIndex: 2, locatorType: "page", locatorLabel: null, chunkIndex: 0, score: 0.01, text: "苹果",
});
const reply = (content: string, toolCalls: ToolCall[] = [], usage: CompletionResult["usage"] = null): CompletionResult =>
  ({ content, toolCalls, usage });
const call = (id: string, name: string, args: string): ToolCall =>
  ({ id, type: "function", function: { name, arguments: args } });
const messagesOf = (mock: ReturnType<typeof vi.fn>, index: number): ChatMessage[] =>
  (mock.mock.calls[index] as unknown as [ChatMessage[]])[0];

function deps(documents: DocumentView[], model: unknown) {
  return {
    listDocuments: async () => documents,
    retrieve: async () => [chunk(documents[0]!.id, documents[0]!.filename)],
    search: vi.fn(async () => [] as RetrievedChunk[]),
    read: vi.fn(async () => "本页正文"),
    llm: model as never,
  };
}

describe("编排层 · 原生工具与有界取数", () => {
  it("默认一次作答：模型直接给出答案时不取数，并把用量写入统计", async () => {
    const { orchestrate } = await import(modulePath);
    const model = { model: "m", complete: vi.fn(async () => reply("根据资料 [1]，苹果。", [], { promptTokens: 20, completionTokens: 6, cachedTokens: 12 })) };
    const result = await orchestrate({ question: "苹果是什么", documentId: null, history: [] }, deps([view("a.pdf")], model));
    expect(model.complete).toHaveBeenCalledTimes(1);
    expect(result).toMatchObject({ level: "l1", found: true, answer: "根据资料 [1]，苹果。", reason: "found", source: "agent.ask" });
    expect(result.stats).toMatchObject({ modelCalls: 1, toolCalls: 0, promptTokens: 20, completionTokens: 6, cachedTokens: 12 });
  });

  it("模型发出原生取数请求时增量追加 assistant + tool 消息再问一次", async () => {
    const { orchestrate } = await import(modulePath);
    let calls = 0;
    const model = { model: "m", complete: vi.fn(async () =>
      calls++ === 0 ? reply("", [call("c1", "documents_list", "{}")]) : reply("共 2 份资料 [1]。")) };
    const result = await orchestrate({ question: "我有哪些资料", documentId: null, history: [] },
      deps([view("a.pdf"), view("b.pdf")], model));
    expect(model.complete).toHaveBeenCalledTimes(2);
    const second = messagesOf(model.complete, 1);
    const assistant = second.find((message) => message.role === "assistant");
    expect(assistant).toMatchObject({ role: "assistant", tool_calls: [call("c1", "documents_list", "{}")] });
    const toolMessage = second.find((message) => message.role === "tool");
    expect(toolMessage).toMatchObject({ role: "tool", tool_call_id: "c1" });
    expect((toolMessage as { content: string }).content).toContain("a.pdf");
    expect(result).toMatchObject({ found: true, answer: "共 2 份资料 [1]。" });
    expect(result.stats).toMatchObject({ modelCalls: 2, toolCalls: 1 });
  });

  it("单文档会话里工具也只能看见该份资料", async () => {
    const { orchestrate } = await import(modulePath);
    const target = view("目标.pdf");
    let calls = 0;
    const model = { model: "m", complete: vi.fn(async () =>
      calls++ === 0 ? reply("", [call("c1", "documents_list", "{}")]) : reply("只有一份。")) };
    await orchestrate({ question: "有哪些", documentId: target.id, history: [] }, deps([target, view("其他.pdf")], model));
    const toolMessage = messagesOf(model.complete, 1).find((message) => message.role === "tool") as { content: string };
    expect(toolMessage.content).toContain("目标.pdf");
    expect(toolMessage.content).not.toContain("其他.pdf");
  });

  it("取数达上限仍只要数时收敛为清单 + 片段，不外泄工具协议", async () => {
    const { orchestrate } = await import(modulePath);
    const { TOOL_MAX_CALLS } = await import("../qa/tools");
    const model = { model: "m", complete: vi.fn(async () => reply("", [call("c1", "documents_list", "{}")])) };
    const result = await orchestrate({ question: "问题", documentId: null, history: [] }, deps([view("a.pdf")], model));
    expect(model.complete).toHaveBeenCalledTimes(1 + TOOL_MAX_CALLS);
    expect(result.found).toBe(true);
    expect(result.answer).toContain("当前资料");
    expect(result.answer).not.toContain("tool_calls");
  });

  it("历史外发二次过滤：引用了受限资料的旧轮次不再进入模型上下文", async () => {
    const { orchestrate } = await import(modulePath);
    const restrictedId = randomUUID();
    const model = { model: "m", complete: vi.fn(async () => reply("好的。")) };
    await orchestrate({
      question: "继续", documentId: null,
      history: [
        { role: "user", content: "涉密资料说了啥", documentIds: [restrictedId] },
        { role: "assistant", content: "涉密资料正文……", documentIds: [restrictedId] },
        { role: "user", content: "无关问题" },
        { role: "assistant", content: "无关回答" },
      ],
      restrictedDocumentIds: new Set([restrictedId]),
    }, deps([view("a.pdf")], model));
    const messages = messagesOf(model.complete, 0);
    const joined = messages.map((message) => ("content" in message ? message.content ?? "" : "")).join("\n");
    expect(joined).not.toContain("涉密资料");
    expect(joined).toContain("无关回答");
  });

  it("无模型时降级为清单 + 片段，且不暴露取数协议", async () => {
    const { orchestrate } = await import(modulePath);
    const result = await orchestrate({ question: "解析状态怎么样", documentId: null, history: [] }, deps([view("a.pdf")], null));
    expect(result).toMatchObject({ level: "l0", found: true, reason: "found", source: "agent.ask" });
    expect(result.answer).toContain("当前资料（1 份）");
  });
});
