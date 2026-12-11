import { describe, expect, it, vi } from "vitest";

const modulePath = "./answer";
const chunk = (score: number, pageNumber = 1, text = "正文片段") => ({
  documentId: "d1", filename: "手册.pdf", pageNumber, chunkIndex: 0, score, text,
});
const llm = (content: string) => ({ model: "m", complete: vi.fn(async () => content) });

describe("分级生成", () => {
  it("无命中直接返回未找到，不调用 LLM", async () => {
    const { answer } = await import(modulePath);
    const model = llm("不应被调用");
    const result = await answer({ question: "问题", chunks: [] }, model);
    expect(result).toMatchObject({ level: "l0", found: false, answer: null, citations: [] });
    expect(model.complete).not.toHaveBeenCalled();
  });

  it("空问题返回未找到", async () => {
    const { answer } = await import(modulePath);
    expect(await answer({ question: "   ", chunks: [chunk(0.04)] }, null))
      .toMatchObject({ found: false, citations: [] });
  });

  it("高置信命中走 L0，直接回片段并标注出处，不调用 LLM", async () => {
    const { answer } = await import(modulePath);
    const model = llm("不应被调用");
    const result = await answer({ question: "问题", chunks: [chunk(0.04, 3, "结论在第三页")] }, model);
    expect(model.complete).not.toHaveBeenCalled();
    expect(result).toMatchObject({ level: "l0", found: true });
    expect(result.answer).toContain("手册.pdf 第3页");
    expect(result.answer).toContain("结论在第三页");
    expect(result.citations[0]).toMatchObject({ pageNumber: 3, filename: "手册.pdf" });
  });

  it("未配置 LLM 时降级为 L0，仅返回片段", async () => {
    const { answer } = await import(modulePath);
    const result = await answer({ question: "问题", chunks: [chunk(0.01)] }, null);
    expect(result).toMatchObject({ level: "l0", found: true });
  });

  it("低置信命中且有 LLM 时走 L1，返回生成答案与出处", async () => {
    const { answer } = await import(modulePath);
    const model = llm("根据资料 [1]，答案为甲。");
    const result = await answer({ question: "问题", chunks: [chunk(0.012, 2)] }, model);
    expect(model.complete).toHaveBeenCalledTimes(1);
    const [messages] = (model.complete as ReturnType<typeof vi.fn>).mock.calls[0] as [{ role: string; content: string }[]];
    expect(messages[0].content).toContain("未找到");
    expect(messages[1].content).toContain("手册.pdf 第2页");
    expect(messages[1].content).toContain("问题");
    expect(result).toMatchObject({ level: "l1", found: true, answer: "根据资料 [1]，答案为甲。" });
    expect(result.citations).toHaveLength(1);
  });

  it("LLM 判定资料不足时返回未找到", async () => {
    const { answer } = await import(modulePath);
    const result = await answer({ question: "问题", chunks: [chunk(0.012)] }, llm("未找到"));
    expect(result).toMatchObject({ level: "l1", found: false, answer: null, citations: [] });
  });

  it("LLM 失败收敛为 llm_failed", async () => {
    const { answer } = await import(modulePath);
    const failing = { model: "m", complete: vi.fn(async () => { throw new Error("boom"); }) };
    await expect(answer({ question: "问题", chunks: [chunk(0.012)] }, failing))
      .rejects.toMatchObject({ code: "llm_failed" });
  });

  it("片段过长时截断并加省略号", async () => {
    const { answer } = await import(modulePath);
    const long = "甲".repeat(400);
    const result = await answer({ question: "问题", chunks: [chunk(0.04, 1, long)] }, null);
    expect(result.citations[0].snippet).toHaveLength(301);
    expect(result.citations[0].snippet.endsWith("…")).toBe(true);
  });
});
