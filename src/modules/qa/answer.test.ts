import { randomUUID } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import type { DocumentView } from "../documents/types";

const modulePath = "./answer";
const policyPath = "./policy";
const chunk = (score: number, pageNumber = 1, text = "正文片段") => ({
  documentId: "d1", filename: "手册.pdf", pageNumber, chunkIndex: 0, score, text,
});
const view = (filename: string, extra: Partial<DocumentView> = {}): DocumentView => ({
  id: randomUUID(), filename, sizeBytes: 100, createdAt: "2026-12-13T00:00:00.000Z",
  status: "stored", cleanupPending: false, documentType: null,
  parseStatus: "succeeded", parseProgress: 2, parseTotal: 2, parseError: null, ...extra,
});
const llm = (content: string) => ({ model: "m", complete: vi.fn(async () => content) });

describe("统一作答口径", () => {
  it("系统提示写明是非给结论、开放如实说缺，都不得编造", async () => {
    const { ANSWER_POLICY } = await import(policyPath);
    expect(ANSWER_POLICY).toContain("是非问句");
    expect(ANSWER_POLICY).toContain("明确结论");
    expect(ANSWER_POLICY).toContain("开放问句");
    expect(ANSWER_POLICY).toContain("资料里没有相关内容");
    expect(ANSWER_POLICY).toContain("不得编造");
  });

  it("资料清单只带元数据：文件名 / 解析状态 / 页数，不含正文", async () => {
    const { documentListText } = await import(policyPath);
    const text = documentListText([
      view("谢莺-前端工程师-4年.pdf"),
      view("最简单的图形与最复杂的信息.pdf", { parseStatus: "failed", parseProgress: 0, parseTotal: 213, parseError: "limit_exceeded" }),
    ]);
    expect(text).toContain("- 谢莺-前端工程师-4年.pdf · 解析完成（2/2 页）");
    expect(text).toContain("- 最简单的图形与最复杂的信息.pdf · 解析失败（共 213 页，超过 200 页上限。）");
  });

  it("提示里带资料清单与片段，且限定只依据资料作答", async () => {
    const { buildAnswerPrompt } = await import(policyPath);
    const prompt = buildAnswerPrompt({
      question: "报销上限多少", documents: [view("制度.pdf")], chunks: [chunk(0.01, 3, "单笔上限 5000 元")],
    });
    expect(prompt.system).toContain("资料清单");
    expect(prompt.user).toContain("- 制度.pdf");
    expect(prompt.user).toContain("[1] 手册.pdf 第3页");
    expect(prompt.user).toContain("问题：报销上限多少");
  });

  it("未获准外发的资料在清单里带标记，口径说明只可引用元数据", async () => {
    const { documentListText, ANSWER_POLICY } = await import(policyPath);
    const restricted = view("内部机密.pdf");
    const text = documentListText([view("公开.pdf"), restricted], new Set([restricted.id]));
    expect(text).toContain("- 公开.pdf · 解析完成（2/2 页）");
    expect(text).toContain("- 内部机密.pdf · 解析完成（2/2 页） · 未获准外发（仅元数据可见）");
    expect(ANSWER_POLICY).toContain("未获准外发");
    expect(ANSWER_POLICY).toContain("元数据");
  });
});

describe("统一作答生成", () => {
  it("无问题直接返回未找到", async () => {
    const { answer } = await import(modulePath);
    expect(await answer({ question: "   ", documents: [view("a.pdf")], chunks: [chunk(0.04)] }, null))
      .toMatchObject({ found: false, citations: [] });
  });

  it("资料清单与召回片段全空时回未找到，不调用模型", async () => {
    const { answer } = await import(modulePath);
    const model = llm("不应被调用");
    const result = await answer({ question: "报销制度怎么走", documents: [], chunks: [] }, model);
    expect(result).toMatchObject({ level: "l0", found: false, answer: null, citations: [] });
    expect(model.complete).not.toHaveBeenCalled();
  });

  it("没有模型时降级为「清单 + 片段」，绝不静默回未找到", async () => {
    const { answer } = await import(modulePath);
    const result = await answer({ question: "解析状态怎么样", documents: [view("a.pdf")], chunks: [chunk(0.01, 2, "片段正文")] }, null);
    expect(result).toMatchObject({ level: "l0", found: true });
    expect(result.answer).toContain("当前资料（1 份）");
    expect(result.answer).toContain("- a.pdf · 解析完成（2/2 页）");
    expect(result.answer).toContain("手册.pdf 第2页");
  });

  it("有模型时一次归纳作答，返回模型文本与出处", async () => {
    const { answer } = await import(modulePath);
    const model = llm("资料中未见 AI 相关经历，判断为不具备 [1]。");
    const result = await answer({ question: "谢莺会不会 AI", documents: [view("谢莺.pdf")], chunks: [chunk(0.012, 2)] }, model);
    expect(model.complete).toHaveBeenCalledTimes(1);
    const [messages] = (model.complete as ReturnType<typeof vi.fn>).mock.calls[0] as [{ role: string; content: string }[]];
    expect(messages[0].content).toContain("资料清单");
    expect(messages[1].content).toContain("- 谢莺.pdf");
    expect(result).toMatchObject({ level: "l1", found: true, answer: "资料中未见 AI 相关经历，判断为不具备 [1]。" });
    expect(result.citations).toHaveLength(1);
  });

  it("只有资料清单、没有正文片段时也能作答（清单类问题）", async () => {
    const { answer } = await import(modulePath);
    const model = llm("共 1 份资料：a.pdf。");
    const result = await answer({ question: "我有哪些资料", documents: [view("a.pdf")], chunks: [] }, model);
    expect(result).toMatchObject({ level: "l1", found: true });
    expect(model.complete).toHaveBeenCalledTimes(1);
  });

  it("未获准外发的命中片段只回填 localCitations，绝不写进提示", async () => {
    const { answer } = await import(modulePath);
    const model = llm("根据资料 [1]。");
    const result = await answer({
      question: "问题", documents: [view("a.pdf")],
      chunks: [chunk(0.01, 1, "公开正文")], localChunks: [chunk(0.5, 9, "机密正文")],
    }, model);
    const [messages] = (model.complete as ReturnType<typeof vi.fn>).mock.calls[0] as [{ content: string }[]];
    expect(messages[1].content).toContain("公开正文");
    expect(messages[1].content).not.toContain("机密正文");
    expect(result.citations.map((citation: { snippet: string }) => citation.snippet)).toEqual(["公开正文"]);
    expect(result.localCitations.map((citation: { snippet: string }) => citation.snippet)).toEqual(["机密正文"]);
  });

  it("模型失败收敛为 llm_failed", async () => {
    const { answer } = await import(modulePath);
    const failing = { model: "m", complete: vi.fn(async () => { throw new Error("boom"); }) };
    await expect(answer({ question: "问题", documents: [view("a.pdf")], chunks: [chunk(0.012)] }, failing))
      .rejects.toMatchObject({ code: "llm_failed" });
  });

  it("模型返回空文本时回未找到", async () => {
    const { answer } = await import(modulePath);
    const result = await answer({ question: "问题", documents: [view("a.pdf")], chunks: [chunk(0.012)] }, llm("   "));
    expect(result).toMatchObject({ level: "l1", found: false, answer: null });
  });

  it("片段过长时截断并加省略号", async () => {
    const { answer } = await import(modulePath);
    const long = "甲".repeat(400);
    const result = await answer({ question: "问题", documents: [view("a.pdf")], chunks: [chunk(0.04, 1, long)] }, null);
    expect(result.citations[0].snippet).toHaveLength(301);
    expect(result.citations[0].snippet.endsWith("…")).toBe(true);
  });
});
