import { randomUUID } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import type { DocumentView } from "../documents/types";
import type { ParseErrorCode, ParseStatus } from "../parsing/types";
import { clarifyCapability, listDocumentsCapability, qaAnswerCapability, queryDocumentsCapability } from "./capabilities";

const context = { question: "问题", documentId: null, history: [], params: {} };

// 按当前开发库 eap_v1_local 的真实 4 份可见资料与解析状态构造。
const view = (filename: string, parseStatus: ParseStatus | null, extra: Partial<DocumentView> = {}): DocumentView => ({
  id: randomUUID(), filename, sizeBytes: 100, createdAt: "2026-12-13T00:00:00.000Z",
  status: "stored", cleanupPending: false,
  parseStatus, parseProgress: 0, parseTotal: 0, parseError: null as ParseErrorCode | null, ...extra,
});
const library = () => [
  view("ai应用架构师 张诗琰 8年.pdf", "succeeded", { parseProgress: 3, parseTotal: 3 }),
  view("谢莺-前端工程师-4年.pdf", "succeeded", { parseProgress: 2, parseTotal: 2 }),
  view("东吴&漆海兵兼职协议.pdf", "no_text", { parseProgress: 2, parseTotal: 2 }),
  view("最简单的图形与最复杂的信息.pdf", "failed", { parseProgress: 0, parseTotal: 213, parseError: "limit_exceeded" }),
];

describe("列出资料能力", () => {
  it("把可见文件整理成清单式回答", async () => {
    const capability = listDocumentsCapability(async () => [view("a.pdf", "succeeded"), view("b.pdf", "succeeded")]);
    const result = await capability.run(context);
    expect(result).toMatchObject({ level: "l0", found: true, reason: "found" });
    expect(result.answer).toContain("共 2 份资料");
    expect(result.answer).toContain("[1] a.pdf");
    expect(result.answer).toContain("[2] b.pdf");
    expect(result.citations).toEqual([]);
  });

  it("没有可见文件时明确回「未找到」", async () => {
    const capability = listDocumentsCapability(async () => []);
    await expect(capability.run(context)).resolves.toMatchObject({ found: false, answer: null, reason: "no_match" });
  });
});

describe("资料查询能力", () => {
  const query = (status?: string) => queryDocumentsCapability(async () => library())
    .run({ ...context, params: status ? { status } : {} });

  it("「哪些文件正常解析了」只列解析完成的两份", async () => {
    const result = await query("succeeded");
    expect(result).toMatchObject({ found: true, reason: "found" });
    expect(result.answer).toContain("「解析完成」的资料共 2 份");
    expect(result.answer).toContain("ai应用架构师 张诗琰 8年.pdf · 解析完成（3/3 页）");
    expect(result.answer).toContain("谢莺-前端工程师-4年.pdf · 解析完成（2/2 页）");
    expect(result.answer).not.toContain("最简单的图形与最复杂的信息.pdf");
    expect(result.answer).not.toContain("东吴&漆海兵兼职协议.pdf");
  });

  it("「有哪些文件没解析成功」列出失败与无正文两份", async () => {
    const result = await query("unfinished");
    expect(result.found).toBe(true);
    expect(result.answer).toContain("「未成功解析」的资料共 2 份");
    expect(result.answer).toContain("最简单的图形与最复杂的信息.pdf · 解析失败");
    expect(result.answer).toContain("东吴&漆海兵兼职协议.pdf · 未提取到正文 · 疑似扫描件");
    expect(result.answer).not.toContain("ai应用架构师");
  });

  it("「哪个文件解析失败了」带出超页数的真实原因", async () => {
    const result = await query("failed");
    expect(result.found).toBe(true);
    expect(result.answer).toContain("最简单的图形与最复杂的信息.pdf · 解析失败 · 共 213 页，超过 200 页上限。");
    expect(result.answer).not.toContain("谢莺-前端工程师-4年.pdf");
  });

  it("未提取到正文单独可查", async () => {
    const result = await query("no_text");
    expect(result.answer).toContain("东吴&漆海兵兼职协议.pdf · 未提取到正文 · 疑似扫描件");
    expect(result.answer).not.toContain("ai应用架构师");
  });

  it("「解析状态怎么样」逐条标状态，默认列全部", async () => {
    const result = await query();
    expect(result.answer).toContain("当前共 4 份资料");
    expect(result.answer).toContain("解析完成（3/3 页）");
    expect(result.answer).toContain("未提取到正文 · 疑似扫描件");
    expect(result.answer).toContain("解析失败 · 共 213 页");
  });

  it("筛选后没有命中时回「未找到」", async () => {
    const capability = queryDocumentsCapability(async () => [view("a.pdf", "succeeded")]);
    await expect(capability.run({ ...context, params: { status: "failed" } }))
      .resolves.toMatchObject({ found: false, answer: null, reason: "no_match" });
  });

  it("未知筛选值按全部处理", async () => {
    const result = await query("bogus");
    expect(result.answer).toContain("当前共 4 份资料");
  });

  it("追问指代改写后按文件名收窄到具体资料", async () => {
    const result = await queryDocumentsCapability(async () => library())
      .run({ question: "谢莺-前端工程师-4年.pdf 的解析状态怎么样", documentId: null, history: [], params: {} });
    expect(result.answer).toContain("匹配「谢莺-前端工程师-4年.pdf」的资料共 1 份");
    expect(result.answer).toContain("谢莺-前端工程师-4年.pdf · 解析完成（2/2 页）");
    expect(result.answer).not.toContain("ai应用架构师");
  });

  it("显式 name 参数也能收窄", async () => {
    const result = await queryDocumentsCapability(async () => library())
      .run({ question: "它呢", documentId: null, history: [], params: { name: "兼职协议" } });
    expect(result.answer).toContain("匹配「兼职协议」的资料共 1 份");
    expect(result.answer).toContain("东吴&漆海兵兼职协议.pdf · 未提取到正文 · 疑似扫描件");
  });
});

describe("资料问答能力", () => {
  it("沿用传入的执行逻辑并回传其结果", async () => {
    const run = vi.fn(async () => ({ level: "l0" as const, found: true, answer: "片段", citations: [], reason: "found" as const }));
    const capability = qaAnswerCapability(run);
    await expect(capability.run(context)).resolves.toMatchObject({ answer: "片段" });
    expect(run).toHaveBeenCalledWith(context);
  });
});

describe("澄清能力", () => {
  it("无法判定意图时反问并给出示例问法", async () => {
    const result = await clarifyCapability().run(context);
    expect(result).toMatchObject({ found: false, reason: "need_clarify", citations: [] });
    expect(result.answer).toContain("我还没太理解");
    expect(result.answer).toContain("我有哪些资料");
  });
});
