import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
const modulePath = "./preview";
const labelPath = "../../modules/parsing/labels";
describe("解析正文预览", () => {
  it("所有状态区分未解析、失败、部分提取和无正文", async () => {
    const { parseLabel } = await import(labelPath);
    expect(parseLabel(null)).toBe("尚未解析");
    expect(parseLabel("queued")).toBe("等待解析");
    expect(parseLabel("running")).toBe("解析中");
    expect(parseLabel("partial")).toBe("部分内容未提取到文本");
    expect(parseLabel("no_text")).toBe("未提取到正文");
    expect(parseLabel("failed")).toBe("解析失败");
  });
  it("失败原因按错误码给出中文说明", async () => {
    const { parseErrorReason } = await import(labelPath);
    expect(parseErrorReason(null)).toBeNull();
    expect(parseErrorReason("limit_exceeded")).toContain("5000 块");
    expect(parseErrorReason("limit_exceeded", 213)).toBe("共 213 页/块，超过 5000 上限。");
    expect(parseErrorReason("storage_failed")).toContain("存储");
    expect(parseErrorReason("invalid_pdf")).toContain("损坏");
  });
  it("纯文本显示不执行 HTML，保留换行和页码", async () => {
    const { PageText } = await import(modulePath);
    const html = renderToStaticMarkup(createElement(PageText, { sourceType: "pdf", page: {
      jobId: "test", blockIndex: 2, locatorType: "page", locatorLabel: null, text: "<script>alert(1)</script>\n费用 100 元", textLength: 32, extractionStatus: "text",
    }, loading: false }));
    expect(html).toContain("第 2 页");
    expect(html).toContain("&lt;script&gt;");
    expect(html).not.toContain("<script>");
    expect(html).toContain("\n费用 100 元");
  });
  it("加载中不显示旧正文，无文字页不假称扫描件", async () => {
    const { PageText } = await import(modulePath);
    const html = renderToStaticMarkup(createElement(PageText, { sourceType: "pdf", page: null, loading: true }));
    expect(html).toContain("正在读取正文");
    const empty = renderToStaticMarkup(createElement(PageText, { sourceType: "pdf", page: { jobId: "test", blockIndex: 1,
      locatorType: "page", locatorLabel: null, text: "", textLength: 0, extractionStatus: "no_text" }, loading: false }));
    expect(empty).toContain("本页未提取到文本");
    expect(empty).not.toContain("本页是扫描件");
  });
});

describe("问答入口与引用", () => {
  const qaPath = "./qa-panel";
  const citation = { documentId: "doc-a", filename: "员工手册.pdf", blockIndex: 4, locatorType: "page" as const, locatorLabel: null, chunkIndex: 0, snippet: "片段" };
  it("只接受 1–200 字的非空问题", async () => {
    const { canAsk } = await import(qaPath);
    expect(canAsk("")).toBe(false);
    expect(canAsk("   ")).toBe(false);
    expect(canAsk("a".repeat(200))).toBe(true);
    expect(canAsk("a".repeat(201))).toBe(false);
  });
  it("高置信命中直接展示原文片段，单份资料不重复罗列出处", async () => {
    const { AnswerView } = await import(qaPath);
    const html = renderToStaticMarkup(createElement(AnswerView, {
      onJump: () => {}, answer: { level: "l0", found: true, answer: "[1] 员工手册.pdf 第4页：请于每年 12 月完成体检", citations: [citation] },
    }));
    expect(html).toContain("员工手册.pdf 第4页");
    expect(html).not.toContain("qa-citation");
  });
  it("跨资料命中时列出可点出处，标注文件名与页码", async () => {
    const { AnswerView } = await import(qaPath);
    const html = renderToStaticMarkup(createElement(AnswerView, {
      onJump: () => {}, answer: { level: "l1", found: true, answer: "请见 [1] 与 [2]",
        citations: [citation, { ...citation, documentId: "doc-b", filename: "报销制度.pdf", blockIndex: 7 }] },
    }));
    expect(html).toContain("打开 员工手册.pdf 第 4 页");
    expect(html).toContain("打开 报销制度.pdf 第 7 页");
  });
  it("未命中时明确显示「未找到」，不展示引用", async () => {
    const { AnswerView } = await import(qaPath);
    const html = renderToStaticMarkup(createElement(AnswerView, {
      onJump: () => {}, answer: { level: "l1", found: false, answer: null, citations: [] },
    }));
    expect(html).toContain("未找到");
    expect(html).not.toContain("qa-citation");
  });
  it("标注答案来源（统一入口）", async () => {
    const { AnswerView } = await import(qaPath);
    const html = renderToStaticMarkup(createElement(AnswerView, {
      onJump: () => {}, answer: { level: "l0", found: true, answer: "共 4 份资料", citations: [], source: "agent.ask" },
    }));
    expect(html).toContain("来源 · 资料库");
  });
  it("空结果按原因码给不同提示，澄清与未找到区分开", async () => {
    const { AnswerView } = await import(qaPath);
    const clarify = renderToStaticMarkup(createElement(AnswerView, {
      onJump: () => {}, answer: { level: "l0", found: false, answer: null, citations: [], reason: "need_clarify" },
    }));
    expect(clarify).toContain("需要更明确的问题");
    expect(clarify).not.toContain("未找到");
    const noMatch = renderToStaticMarkup(createElement(AnswerView, {
      onJump: () => {}, answer: { level: "l1", found: false, answer: null, citations: [], reason: "no_match" },
    }));
    expect(noMatch).toContain("没有找到相关资料");
  });
  it("单份资料内提问复用同一交互并标注范围", async () => {
    const { QuestionPanel } = await import(qaPath);
    const html = renderToStaticMarkup(createElement(QuestionPanel, { documentId: "doc-1", documentName: "员工手册.pdf", onJump: () => {} }));
    expect(html).toContain("针对「员工手册.pdf」提问");
    expect(html).toContain("qa-question-doc-1");
  });
  it("跨资料库提问不带文档范围，使用独立输入", async () => {
    const { QuestionPanel } = await import(qaPath);
    const html = renderToStaticMarkup(createElement(QuestionPanel, { onJump: () => {} }));
    expect(html).toContain("跨资料库提问");
    expect(html).toContain("qa-question-all");
  });
  it("单一来源时不重复罗列出处", async () => {
    const { showsReferencedFiles } = await import(qaPath);
    expect(showsReferencedFiles([citation])).toBe(false);
    expect(showsReferencedFiles([citation, { ...citation, blockIndex: 5 }])).toBe(false);
    expect(showsReferencedFiles([citation, { ...citation, documentId: "doc-b" }])).toBe(true);
  });
  it("未获准外发的命中片段以本地小节展示并可打开资料", async () => {
    const { AnswerView } = await import(qaPath);
    const html = renderToStaticMarkup(createElement(AnswerView, {
      onJump: () => {}, answer: { level: "l1", found: true, answer: "见 [1]。", citations: [citation],
        localCitations: [{ ...citation, documentId: "doc-secret", filename: "内部机密.pdf", blockIndex: 9, snippet: "机密片段正文" }] },
    }));
    expect(html).toContain("因权限未外发，以下片段仅本地展示");
    expect(html).toContain("机密片段正文");
    expect(html).toContain("内部机密.pdf · 第 9 页");
    expect(html).toContain("打开资料");
  });
  it("没有未获准片段时不显示本地小节", async () => {
    const { AnswerView } = await import(qaPath);
    const html = renderToStaticMarkup(createElement(AnswerView, {
      onJump: () => {}, answer: { level: "l0", found: true, answer: "共 4 份资料", citations: [], source: "agent.ask" },
    }));
    expect(html).not.toContain("因权限未外发");
  });
});
