import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
const modulePath = "./preview";
describe("解析正文预览", () => {
  it("所有状态区分未解析、失败、部分提取和无正文", async () => {
    const { parseLabel } = await import(modulePath);
    expect(parseLabel(null)).toBe("尚未解析");
    expect(parseLabel("queued")).toBe("等待解析");
    expect(parseLabel("running")).toBe("解析中");
    expect(parseLabel("partial")).toBe("部分页面未提取到文本");
    expect(parseLabel("no_text")).toBe("未提取到正文");
    expect(parseLabel("failed")).toBe("解析失败");
  });
  it("纯文本显示不执行 HTML，保留换行和页码", async () => {
    const { PageText } = await import(modulePath);
    const html = renderToStaticMarkup(createElement(PageText, { page: {
      jobId: "test", pageNumber: 2, text: "<script>alert(1)</script>\n费用 100 元", textLength: 32, extractionStatus: "text",
    }, loading: false }));
    expect(html).toContain("第 2 页");
    expect(html).toContain("&lt;script&gt;");
    expect(html).not.toContain("<script>");
    expect(html).toContain("\n费用 100 元");
  });
  it("加载中不显示旧正文，无文字页不假称扫描件", async () => {
    const { PageText } = await import(modulePath);
    const html = renderToStaticMarkup(createElement(PageText, { page: null, loading: true }));
    expect(html).toContain("正在读取正文");
    const empty = renderToStaticMarkup(createElement(PageText, { page: { jobId: "test", pageNumber: 1,
      text: "", textLength: 0, extractionStatus: "no_text" }, loading: false }));
    expect(empty).toContain("本页未提取到文本");
    expect(empty).not.toContain("本页是扫描件");
  });
});
