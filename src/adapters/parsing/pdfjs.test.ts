import { describe, expect, it } from "vitest";
import { samplePdf } from "./fixture";

const modulePath = "./pdfjs.mjs";
describe("PDF.js 真实文字提取", () => {
  it("按页提取并保留基础换行，不把空页识别为扫描件", async () => {
    const { extractPdf } = await import(modulePath);
    const pages = await extractPdf(samplePdf(["Hello EAP", ""]));
    expect(pages).toHaveLength(2);
    expect(pages[0]).toMatchObject({ blockIndex: 1, locatorType: "page", text: "Hello EAP\nLine two", extractionStatus: "text" });
    expect(pages[1]).toMatchObject({ blockIndex: 2, locatorType: "page", text: "", extractionStatus: "no_text" });
  });
  it("损坏文件明确失败", async () => {
    const { extractPdf } = await import(modulePath);
    await expect(extractPdf(Buffer.from("%PDF-invalid"))).rejects.toMatchObject({ code: "invalid_pdf" });
  });
  it("密码保护文件要求密码，不绕过保护", async () => {
    const { extractPdf } = await import(modulePath);
    await expect(extractPdf(samplePdf([""], true))).rejects.toMatchObject({ code: "password_required" });
  });
  it("页数与正文限额明确拒绝", async () => {
    const { extractPdf } = await import(modulePath);
    await expect(extractPdf(samplePdf(), { maxPages: 1 })).rejects.toMatchObject({ code: "limit_exceeded" });
    await expect(extractPdf(samplePdf(), { maxTextBytes: 2 })).rejects.toMatchObject({ code: "limit_exceeded" });
  });
  it("按页回报进度，起点先给出总页数", async () => {
    const { extractPdf } = await import(modulePath);
    const seen: { pageNumber: number; totalPages: number }[] = [];
    await extractPdf(samplePdf(["Hello EAP", ""]), { onProgress: (progress: { pageNumber: number; totalPages: number }) => seen.push(progress) });
    expect(seen.map((progress) => progress.pageNumber)).toEqual([0, 1, 2]);
    expect(seen[0]).toEqual({ pageNumber: 0, totalPages: 2 });
    expect(seen.at(-1)).toEqual({ pageNumber: 2, totalPages: 2 });
  });
});
