import { randomUUID } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import type { DocumentView } from "../documents/types";
import type { RetrievedChunk } from "../qa/retrieval";

const modulePath = "./orchestrator";
const policyPath = "../qa/policy";
const view = (filename: string, extra: Partial<DocumentView> = {}): DocumentView => ({
  id: randomUUID(), filename, sizeBytes: 100, createdAt: "2026-12-13T00:00:00.000Z",
  status: "stored", cleanupPending: false, documentType: null,
  parseStatus: "succeeded", parseProgress: 2, parseTotal: 2, parseError: null, ...extra,
});
const chunk = (documentId: string, filename: string): RetrievedChunk => ({
  documentId, filename, pageNumber: 2, chunkIndex: 0, score: 0.01, text: "苹果",
});

function deps(documents: DocumentView[], model: unknown) {
  return {
    listDocuments: async () => documents,
    retrieve: async () => [chunk(documents[0]!.id, documents[0]!.filename)],
    search: vi.fn(async () => [] as RetrievedChunk[]),
    read: vi.fn(async () => "本页正文"),
    llm: model as never,
  };
}

describe("编排层 · 有界多步取数", () => {
  it("默认一次作答：模型直接给出答案时不取数", async () => {
    const { orchestrate } = await import(modulePath);
    const model = { model: "m", complete: vi.fn(async () => "根据资料 [1]，苹果。") };
    const result = await orchestrate({ question: "苹果是什么", documentId: null, history: [] }, deps([view("a.pdf")], model));
    expect(model.complete).toHaveBeenCalledTimes(1);
    expect(result).toMatchObject({ level: "l1", found: true, answer: "根据资料 [1]，苹果。", reason: "found", source: "agent.ask" });
  });

  it("模型发出取数请求时执行一次，并把结果作为材料再问一次", async () => {
    const { orchestrate } = await import(modulePath);
    const { TOOL_SENTINEL } = await import(policyPath);
    let calls = 0;
    const model = { model: "m", complete: vi.fn(async () => (calls++ === 0 ? `${TOOL_SENTINEL} {"name":"documents.list","args":{}}` : "共 2 份资料 [1]。")) };
    const result = await orchestrate({ question: "我有哪些资料", documentId: null, history: [] }, deps([view("a.pdf"), view("b.pdf")], model));
    expect(model.complete).toHaveBeenCalledTimes(2);
    const [second] = model.complete.mock.calls[1] as unknown as [{ content: string }[]];
    expect(second[0].content).toContain(TOOL_SENTINEL);
    expect(second[1].content).toContain("已取数（documents.list）");
    expect(second[1].content).toContain("a.pdf");
    expect(result).toMatchObject({ found: true, answer: "共 2 份资料 [1]。" });
  });

  it("单文档会话里工具也只能看见该份资料", async () => {
    const { orchestrate } = await import(modulePath);
    const { TOOL_SENTINEL } = await import(policyPath);
    const target = view("目标.pdf");
    let calls = 0;
    const model = { model: "m", complete: vi.fn(async () => (calls++ === 0 ? `${TOOL_SENTINEL} {"name":"documents.list","args":{}}` : "只有一份。")) };
    await orchestrate({ question: "有哪些", documentId: target.id, history: [] }, deps([target, view("其他.pdf")], model));
    const [second] = model.complete.mock.calls[1] as unknown as [{ content: string }[]];
    expect(second[1].content).toContain("目标.pdf");
    expect(second[1].content).not.toContain("其他.pdf");
  });

  it("取数达上限仍只要数时收敛为清单 + 片段，不外泄内部标记", async () => {
    const { orchestrate } = await import(modulePath);
    const { TOOL_SENTINEL } = await import(policyPath);
    const { TOOL_MAX_CALLS } = await import("../qa/tools");
    const model = { model: "m", complete: vi.fn(async () => `${TOOL_SENTINEL} {"name":"documents.list","args":{}}`) };
    const result = await orchestrate({ question: "问题", documentId: null, history: [] }, deps([view("a.pdf")], model));
    expect(model.complete).toHaveBeenCalledTimes(1 + TOOL_MAX_CALLS);
    expect(result.found).toBe(true);
    expect(result.answer).not.toContain(TOOL_SENTINEL);
    expect(result.answer).toContain("当前资料");
  });

  it("无模型时降级为清单 + 片段，且不暴露取数协议", async () => {
    const { orchestrate } = await import(modulePath);
    const result = await orchestrate({ question: "解析状态怎么样", documentId: null, history: [] }, deps([view("a.pdf")], null));
    expect(result).toMatchObject({ level: "l0", found: true, reason: "found", source: "agent.ask" });
    expect(result.answer).toContain("当前资料（1 份）");
  });
});
