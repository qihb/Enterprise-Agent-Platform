import { randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import type { DocumentView } from "../documents/types";
import type { RetrievedChunk } from "./retrieval";

const answerPath = "./answer";
const policyPath = "./policy";
const budgetPath = "./context-budget";
const chunk = (score: number, blockIndex = 1, text = "正文片段"): RetrievedChunk => ({
  documentId: "d1", filename: "手册.pdf", blockIndex, locatorType: "page", locatorLabel: null, chunkIndex: 0, score, text,
});
const view = (filename: string, extra: Partial<DocumentView> = {}): DocumentView => ({
  id: randomUUID(), filename, sizeBytes: 100, createdAt: "2026-12-13T00:00:00.000Z",
  status: "stored", cleanupPending: false, documentType: null, sourceType: "pdf",
  parseStatus: "succeeded", parseProgress: 2, parseTotal: 2, parseError: null, ...extra,
});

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
    expect(text).toContain("- 最简单的图形与最复杂的信息.pdf · 解析失败（共 213 页/块，超过 5000 上限。）");
  });

  it("本轮正文按「清单 + 片段 + 问题」顺序组装，且限定只依据资料作答", async () => {
    const { buildRoundUser } = await import(budgetPath);
    const text = buildRoundUser({
      question: "报销上限多少", documents: [view("制度.pdf")], chunks: [chunk(0.01, 3, "单笔上限 5000 元")],
    });
    expect(text).toContain("资料清单：");
    expect(text).toContain("- 制度.pdf");
    expect(text).toContain("[1] 手册.pdf 第 3 页");
    expect(text).toContain("问题：报销上限多少");
  });

  it("可见资料超过阈值时清单降级为一行汇总，引导按需查清单", async () => {
    const { buildRoundUser, LIST_SUMMARY_THRESHOLD } = await import(budgetPath);
    const many = Array.from({ length: LIST_SUMMARY_THRESHOLD + 1 }, (_, index) => view(`f${index}.pdf`));
    const text = buildRoundUser({ question: "有哪些", documents: many, chunks: [] });
    expect(text).toContain(`共 ${many.length} 份可见资料`);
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

describe("统一作答生成（降级与引用）", () => {
  it("无正文时也给出「清单 + 片段」，绝不静默回未找到", async () => {
    const { degradeText, citationsOf } = await import(answerPath);
    const text = degradeText([view("a.pdf")], citationsOf([chunk(0.01, 2, "片段正文")]));
    expect(text).toContain("当前资料（1 份）");
    expect(text).toContain("- a.pdf · 解析完成（2/2 页）");
    expect(text).toContain("手册.pdf 第 2 页");
  });

  it("清单与片段都为空时降级文本为空串", async () => {
    const { degradeText } = await import(answerPath);
    expect(degradeText([], [])).toBe("");
  });

  it("片段过长时截断并加省略号", async () => {
    const { citationOf, SNIPPET_MAX_CHARS } = await import(answerPath);
    const citation = citationOf(chunk(0.04, 1, "甲".repeat(400)));
    expect([...citation.snippet]).toHaveLength(SNIPPET_MAX_CHARS + 1);
    expect(citation.snippet.endsWith("…")).toBe(true);
  });

  it("引用列表只保留靠前的若干条", async () => {
    const { citationsOf } = await import(answerPath);
    const { RESULT_LIMIT } = await import("./retrieval");
    const many = Array.from({ length: RESULT_LIMIT + 5 }, (_, index) => chunk(0.01, index + 1, `片段${index}`));
    expect(citationsOf(many)).toHaveLength(RESULT_LIMIT);
  });
});

describe("上下文预算装配", () => {
  it("estimateTokens：CJK 按 1、ASCII 按 4 字符≈1", async () => {
    const { estimateTokens } = await import(budgetPath);
    expect(estimateTokens("")).toBe(0);
    expect(estimateTokens("中文")).toBe(2);
    expect(estimateTokens("abcd")).toBe(1);
  });

  it("trimHistory 从最近往前保留并保持以 user 起始", async () => {
    const { trimHistory } = await import(budgetPath);
    const kept = trimHistory([
      { role: "assistant", content: "旧回答" },
      { role: "user", content: "问题一" },
      { role: "assistant", content: "回答一" },
    ], 2400);
    expect(kept[0]?.role).toBe("user");
    expect(kept[kept.length - 1]?.content).toBe("回答一");
  });

  it("filterHistoryByPermissions 剔除引用受限资料的轮次，无引用信息的不误伤", async () => {
    const { filterHistoryByPermissions } = await import(budgetPath);
    const restrictedId = randomUUID();
    const turns = [
      { role: "user" as const, content: "涉密资料的细节", documentIds: [restrictedId] },
      { role: "user" as const, content: "普通提问" },
    ];
    expect(filterHistoryByPermissions(turns, new Set([restrictedId]))).toHaveLength(1);
    expect(filterHistoryByPermissions(turns, undefined)).toHaveLength(2);
  });

  it("filterHistoryByPermissions 剔除涉及已停用 / 撤权服务的轮次，无服务信息的不误伤", async () => {
    const { filterHistoryByPermissions } = await import(budgetPath);
    const turns = [
      { role: "user" as const, content: "报销单 BX-1 的状态", serviceIds: ["svc-oa"] },
      { role: "user" as const, content: "普通提问" },
    ];
    const usable = new Set(["svc-keep"]);
    expect(filterHistoryByPermissions(turns, undefined, usable)).toHaveLength(1);
    expect(filterHistoryByPermissions(turns, undefined, usable)[0]!.content).toBe("普通提问");
    expect(filterHistoryByPermissions(turns, undefined, new Set(["svc-oa"]))).toHaveLength(2);
    // 未提供可用服务集合时不过滤，避免误伤。
    expect(filterHistoryByPermissions(turns, undefined)).toHaveLength(2);
  });

  it("buildMessages 固定 system 前缀在前、可选摘要次之、本轮 user 在最后", async () => {
    const { buildMessages } = await import(budgetPath);
    const messages = buildMessages({
      policy: "POLICY", summary: "早前摘要",
      history: [{ role: "user", content: "上一问" }, { role: "assistant", content: "上一答" }],
      question: "现在的问", documents: [view("a.pdf")], chunks: [],
    });
    expect(messages[0]).toEqual({ role: "system", content: "POLICY" });
    expect(messages[1]).toEqual({ role: "system", content: "会话摘要（较早对话的压缩，仅供参考）：\n早前摘要" });
    expect(messages[messages.length - 1].role).toBe("user");
    expect((messages[messages.length - 1] as { content: string }).content).toContain("问题：现在的问");
  });
});
