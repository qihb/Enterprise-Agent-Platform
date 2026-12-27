import { randomUUID } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import type { DocumentView } from "../documents/types";
import type { ToolDefinition } from "../../adapters/llm/types";
import type { Tool } from "./tools";

const modulePath = "./tools";
const view = (filename: string, extra: Partial<DocumentView> = {}): DocumentView => ({
  id: randomUUID(), filename, sizeBytes: 100, createdAt: "2026-12-13T00:00:00.000Z",
  status: "stored", cleanupPending: false, documentType: null, sourceType: "pdf",
  parseStatus: "succeeded", parseProgress: 2, parseTotal: 2, parseError: null, ...extra,
});

function deps(documents: DocumentView[]) {
  const read = vi.fn(async () => "本页正文");
  const search = vi.fn(async () => [{
    documentId: documents[0]?.id ?? "d1", filename: documents[0]?.filename ?? "手册.pdf",
    blockIndex: 3, locatorType: "page" as const, locatorLabel: null, chunkIndex: 0, score: 0.02, text: "报销上限 5000 元",
  }]);
  return { listDocuments: async () => documents, search, read };
}

async function toolsFor(documents: DocumentView[]): Promise<{ tools: Tool[]; spies: ReturnType<typeof deps> }> {
  const { createTools } = await import(modulePath);
  const spies = deps(documents);
  return { tools: createTools(spies) as Tool[], spies };
}

describe("取数工具", () => {
  it("documents_list 只给元数据，可按类型过滤", async () => {
    const { tools } = await toolsFor([view("劳动合同.pdf", { documentType: "合同" }), view("宣讲.pdf")]);
    const list = tools.find((tool) => tool.name === "documents_list")!;
    const all = await list.run({});
    expect(all).toContain("- 劳动合同.pdf · 合同 · 解析完成（2/2 页）");
    expect(all).toContain("宣讲.pdf");
    const contracts = await list.run({ type: "合同" });
    expect(contracts).toContain("劳动合同.pdf");
    expect(contracts).not.toContain("宣讲.pdf");
    expect(await list.run({ type: "不存在类型" })).toContain("没有");
  });

  it("documents_search 返回文件名 / 页码 / 片段，并可限定某份资料", async () => {
    const { tools, spies } = await toolsFor([view("手册.pdf")]);
    const search = tools.find((tool) => tool.name === "documents_search")!;
    const text = await search.run({ query: "报销", filename: "手册.pdf" });
    expect(spies.search).toHaveBeenCalledWith({ query: "报销", filename: "手册.pdf" });
    expect(text).toContain("手册.pdf 第 3 页");
    expect(text).toContain("报销上限 5000 元");
  });

  it("documents_read 用文件名定位后读该块，缺参不调用数据层", async () => {
    const { tools, spies } = await toolsFor([view("手册.pdf")]);
    const read = tools.find((tool) => tool.name === "documents_read")!;
    const ok = await read.run({ filename: "手册.pdf", blockIndex: 3 });
    expect(spies.read).toHaveBeenCalledWith(expect.objectContaining({ blockIndex: 3 }));
    expect(ok).toContain("手册.pdf 第3页");
    spies.read.mockClear();
    expect(await read.run({ filename: "手册.pdf" })).toContain("参数");
    expect(spies.read).not.toHaveBeenCalled();
  });

  it("documents_aggregate 按类型或解析状态计数", async () => {
    const { tools } = await toolsFor([
      view("a.pdf", { documentType: "合同" }), view("b.pdf", { documentType: "合同" }),
      view("c.pdf", { parseStatus: "failed", parseError: "timeout" }),
    ]);
    const aggregate = tools.find((tool) => tool.name === "documents_aggregate")!;
    expect(await aggregate.run({ groupBy: "type" })).toContain("合同：2 份");
    const byStatus = await aggregate.run({ groupBy: "parseStatus" });
    expect(byStatus).toContain("解析失败：1 份");
    expect(byStatus).toContain("解析完成：2 份");
  });
});

describe("取数请求（原生工具协议）", () => {
  it("工具声明为 OpenAI 原生 function 类型，名称符合命名规则", async () => {
    const { createTools, toolDefinitions, TOOL_MAX_CALLS } = await import(modulePath);
    expect(TOOL_MAX_CALLS).toBe(2);
    const definitions = toolDefinitions(createTools(deps([view("a.pdf")])));
    expect(definitions.every((definition: ToolDefinition) => definition.type === "function")).toBe(true);
    expect(definitions.map((definition: ToolDefinition) => definition.function.name)).toEqual([
      "documents_list", "documents_search", "documents_read", "documents_aggregate",
    ]);
  });

  it("参数 JSON 容错解析：坏 JSON 视为空参数，仍然执行", async () => {
    const { runToolCall } = await import(modulePath);
    const seen: unknown[] = [];
    const tool: Tool = { name: "documents_list", description: "", parameters: {},
      run: vi.fn(async (args: Record<string, unknown>) => { seen.push(args); return "ok"; }) };
    await runToolCall([tool], { id: "c1", name: "documents_list", arguments: "{\"type\":\"合同\"}" });
    await runToolCall([tool], { id: "c2", name: "documents_list", arguments: "不是 JSON" });
    expect(seen).toEqual([{ type: "合同" }, {}]);
  });

  it("未知工具或工具异常都收敛为说明文本，不抛错", async () => {
    const { runToolCall } = await import(modulePath);
    const boom: Tool = { name: "documents_list", description: "", parameters: {},
      run: vi.fn(async () => { throw new Error("x"); }) };
    expect(await runToolCall([boom], { id: "c1", name: "nope", arguments: "{}" })).toContain("没有名为 nope 的工具");
    expect(await runToolCall([boom], { id: "c1", name: "documents_list", arguments: "{}" })).toContain("执行失败");
  });
});
