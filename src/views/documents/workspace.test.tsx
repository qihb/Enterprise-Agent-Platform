import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

// 无 Next 运行时上下文时 useRouter / useSearchParams 会抛错，这里提供最小桩。
vi.mock("next/navigation", () => ({
  useRouter: () => ({ replace: vi.fn(), push: vi.fn(), refresh: vi.fn() }),
  useSearchParams: () => new URLSearchParams(),
}));

const modulePath = "./workspace";
describe("资料页面状态", () => {
  it("未配置时显示配置说明，不显示虚构资料", async () => {
    const { DocumentWorkspace } = await import(modulePath);
    const html = renderToStaticMarkup(createElement(DocumentWorkspace, { initialUnavailable: true }));
    expect(html).toContain("本地保存尚未配置");
    expect(html).toContain("资料尚未加载");
    expect(html).not.toContain("员工手册.pdf");
  });
  it("拒绝不支持的格式、超限和路径文件名，接受受控的五种格式", async () => {
    const { validateFile } = await import(modulePath);
    expect(validateFile({ name: "notes.csv", size: 100, type: "text/csv" })).toBeTruthy();
    expect(validateFile({ name: "large.pdf", size: 101 * 1024 * 1024, type: "application/pdf" })).toBeTruthy();
    expect(validateFile({ name: "../bad.pdf", size: 100, type: "application/pdf" })).toBeTruthy();
    expect(validateFile({ name: "合法.pdf", size: 100, type: "" })).toBeNull();
    expect(validateFile({ name: "说明.md", size: 10, type: "text/markdown" })).toBeNull();
    expect(validateFile({ name: "记录.txt", size: 10, type: "text/plain" })).toBeNull();
    expect(validateFile({ name: "台账.xlsx", size: 10, type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" })).toBeNull();
  });
  it("格式化文件大小和真实状态，不把上传当成解析完成", async () => {
    const { formatSize, statusLabel } = await import(modulePath);
    expect(formatSize(1024)).toBe("1.0 KB");
    expect(statusLabel("stored", false)).toBe("已保存");
    expect(statusLabel("deleted", true)).toBe("已停用 · 待清理");
  });
  it("重复资料副本未清理时不误报原资料保存失败", async () => {
    const { uploadNotice } = await import(modulePath);
    expect(uploadNotice({ duplicate: true, duplicateCleanupPending: true })).toContain("副本清理待处理");
    expect(uploadNotice({ duplicate: true })).toContain("没有重复保存");
    expect(uploadNotice({ duplicate: false })).toContain("资料已保存");
  });
  it("未提取到正文时给出扫描件提示，解析失败时透出具体原因", async () => {
    const { parseHint } = await import(modulePath);
    expect(parseHint("no_text")).toContain("扫描件");
    expect(parseHint("failed", "limit_exceeded")).toContain("5000 块");
    expect(parseHint("failed", "limit_exceeded", 213)).toContain("共 213 页/块");
    expect(parseHint("failed", "invalid_pdf")).toContain("损坏");
    expect(parseHint("failed", null)).toBeNull();
    expect(parseHint("succeeded")).toBeNull();
    expect(parseHint(null)).toBeNull();
  });
  it("跨资料库提问已迁出页面，未配置时仍提示配置", async () => {
    const { DocumentWorkspace } = await import(modulePath);
    const html = renderToStaticMarkup(createElement(DocumentWorkspace, { initialUnavailable: true }));
    expect(html).not.toContain("跨资料库提问");
    expect(html).toContain("本地保存尚未配置");
  });
  it("外发开关对严格受限与未提取正文的资料给出禁用原因，其余可切换", async () => {
    const { externalLockReason } = await import(modulePath);
    expect(externalLockReason({ classification: "restricted", parseStatus: "succeeded" })).toContain("严格受限");
    expect(externalLockReason({ classification: "internal", parseStatus: "failed" })).toContain("未提取到正文");
    expect(externalLockReason({ classification: "internal", parseStatus: "no_text" })).toContain("未提取到正文");
    expect(externalLockReason({ classification: "internal", parseStatus: "succeeded" })).toBeNull();
    expect(externalLockReason({ classification: "confidential", parseStatus: null })).toBeNull();
  });
});
describe("跨库问答请求", () => {
  it("按范围组装 URL：单份资料带 id，跨资料库走总入口", async () => {
    const { askQuestion } = await import("./qa-panel");
    const calls: string[] = [];
    const original = globalThis.fetch;
    // 问答接口已改为 SSE 流式：返回一帧 done，携带最终答案。
    const sse = () => new Response(
      `event: done\ndata: ${JSON.stringify({ level: "l0", found: false, answer: null, citations: [] })}\n\n`,
      { status: 200, headers: { "content-type": "text/event-stream" } },
    );
    globalThis.fetch = ((input: RequestInfo | URL) => {
      calls.push(typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
      return Promise.resolve(sse());
    }) as typeof fetch;
    try {
      await askQuestion({ question: "体检" });
      await askQuestion({ question: "体检", documentId: "doc-1" });
    } finally { globalThis.fetch = original; }
    expect(calls).toEqual(["/api/query", "/api/documents/doc-1/query"]);
  });
});
