import { randomUUID } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import type { DocumentView } from "../documents/types";
import type { Tool } from "./tools";

const modulePath = "./tools";
const policyPath = "./policy";
const view = (filename: string, extra: Partial<DocumentView> = {}): DocumentView => ({
  id: randomUUID(), filename, sizeBytes: 100, createdAt: "2026-12-13T00:00:00.000Z",
  status: "stored", cleanupPending: false, documentType: null,
  parseStatus: "succeeded", parseProgress: 2, parseTotal: 2, parseError: null, ...extra,
});

function deps(documents: DocumentView[]) {
  const read = vi.fn(async () => "本页正文");
  const search = vi.fn(async () => [{
    documentId: documents[0]?.id ?? "d1", filename: documents[0]?.filename ?? "手册.pdf",
    pageNumber: 3, chunkIndex: 0, score: 0.02, text: "报销上限 5000 元",
  }]);
  return { listDocuments: async () => documents, search, read };
}

async function toolsFor(documents: DocumentView[]): Promise<{ tools: Tool[]; spies: ReturnType<typeof deps> }> {
  const { createTools } = await import(modulePath);
  const spies = deps(documents);
  return { tools: createTools(spies) as Tool[], spies };
}

describe("取数工具", () => {
  it("documents.list 只给元数据，可按类型过滤", async () => {
    const { tools } = await toolsFor([view("劳动合同.pdf", { documentType: "合同" }), view("宣讲.pdf")]);
    const list = tools.find((tool) => tool.name === "documents.list")!;
    const all = await list.run({});
    expect(all).toContain("- 劳动合同.pdf · 合同 · 解析完成（2/2 页）");
    expect(all).toContain("宣讲.pdf");
    const contracts = await list.run({ type: "合同" });
    expect(contracts).toContain("劳动合同.pdf");
    expect(contracts).not.toContain("宣讲.pdf");
    expect(await list.run({ type: "不存在类型" })).toContain("没有");
  });

  it("documents.search 返回文件名 / 页码 / 片段，并可限定某份资料", async () => {
    const { tools, spies } = await toolsFor([view("手册.pdf")]);
    const search = tools.find((tool) => tool.name === "documents.search")!;
    const text = await search.run({ query: "报销", filename: "手册.pdf" });
    expect(spies.search).toHaveBeenCalledWith({ query: "报销", filename: "手册.pdf" });
    expect(text).toContain("手册.pdf 第3页");
    expect(text).toContain("报销上限 5000 元");
  });

  it("documents.read 用文件名定位后读该页，缺参不调用数据层", async () => {
    const { tools, spies } = await toolsFor([view("手册.pdf")]);
    const read = tools.find((tool) => tool.name === "documents.read")!;
    const ok = await read.run({ filename: "手册.pdf", pageNumber: 3 });
    expect(spies.read).toHaveBeenCalledWith(expect.objectContaining({ pageNumber: 3 }));
    expect(ok).toContain("手册.pdf 第3页");
    spies.read.mockClear();
    expect(await read.run({ filename: "手册.pdf" })).toContain("参数");
    expect(spies.read).not.toHaveBeenCalled();
  });

  it("documents.aggregate 按类型或解析状态计数", async () => {
    const { tools } = await toolsFor([
      view("a.pdf", { documentType: "合同" }), view("b.pdf", { documentType: "合同" }),
      view("c.pdf", { parseStatus: "failed", parseError: "timeout" }),
    ]);
    const aggregate = tools.find((tool) => tool.name === "documents.aggregate")!;
    expect(await aggregate.run({ groupBy: "type" })).toContain("合同：2 份");
    const byStatus = await aggregate.run({ groupBy: "parseStatus" });
    expect(byStatus).toContain("解析失败：1 份");
    expect(byStatus).toContain("解析完成：2 份");
  });
});

describe("取数请求解析", () => {
  it("仅整条回复以标记开头且为合法 JSON 才算取数", async () => {
    const { parseToolCall, TOOL_MAX_CALLS } = await import(modulePath);
    const { TOOL_SENTINEL } = await import(policyPath);
    expect(TOOL_MAX_CALLS).toBe(2);
    expect(parseToolCall(null)).toBeNull();
    expect(parseToolCall("根据资料 [1]，苹果。")).toBeNull();
    expect(parseToolCall(`${TOOL_SENTINEL} 不是 JSON`)).toBeNull();
    expect(parseToolCall(`${TOOL_SENTINEL} {`)).toBeNull();
    expect(parseToolCall(`答复 ${TOOL_SENTINEL} {"name":"documents.list"}`)).toBeNull();
    expect(parseToolCall(`${TOOL_SENTINEL} {"name":"documents.list","args":{"type":"合同"}}`))
      .toEqual({ name: "documents.list", args: { type: "合同" } });
    expect(parseToolCall(`${TOOL_SENTINEL} {"name":"documents.list"}`))
      .toEqual({ name: "documents.list", args: {} });
  });

  it("未知工具或工具异常都收敛为说明文本，不抛错", async () => {
    const { executeTool } = await import(modulePath);
    const boom = { name: "documents.list", description: "", args: "", run: vi.fn(async () => { throw new Error("x"); }) };
    expect(await executeTool([boom], { name: "nope", args: {} })).toContain("没有名为 nope 的工具");
    expect(await executeTool([boom], { name: "documents.list", args: {} })).toContain("执行失败");
  });
});
