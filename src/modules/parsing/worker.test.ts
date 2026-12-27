import { describe, expect, it } from "vitest";
import { samplePdf } from "../../adapters/parsing/fixture";
const runnerPath = "./runner.ts";
describe("真实独立 PDF 解析子进程", () => {
  it("真实子进程返回两页，报告资源用量而不泄露运行环境", async () => {
    const { runParser } = await import(runnerPath);
    const result = await runParser(samplePdf(), "pdf");
    expect(result.blocks).toHaveLength(2);
    expect(result.blocks[0].text).toBe("Hello EAP\nLine two");
    expect(result.rssBytes).toBeGreaterThan(0);
    expect(result.parserVersion).toBe("pdfjs-6.5.438/lines-v1");
  });
  it("子进程按页上报进度，起步即知总页数", async () => {
    const { runParser } = await import(runnerPath);
    const seen: { page: number; total: number }[] = [];
    await runParser(samplePdf(), "pdf", { onProgress: (progress: { page: number; total: number }) => seen.push(progress) });
    expect(seen.map((progress) => progress.page)).toEqual([0, 1, 2]);
    expect(seen[0]).toEqual({ page: 0, total: 2 });
    expect(seen.at(-1)).toEqual({ page: 2, total: 2 });
  });
  it("子进程返回脱敏损坏或密码错误", async () => {
    const { runParser } = await import(runnerPath);
    await expect(runParser(Buffer.from("%PDF-invalid"), "pdf")).rejects.toMatchObject({ code: "invalid_pdf" });
    await expect(runParser(samplePdf([""], true), "pdf")).rejects.toMatchObject({ code: "password_required" });
  });
  it("实际超时终止子进程，取消后不留下后台解析", async () => {
    const { runParser } = await import(runnerPath);
    await expect(runParser(samplePdf(), "pdf", { timeoutMs: 1 })).rejects.toMatchObject({ code: "timeout" });
    const controller = new AbortController();
    const task = runParser(samplePdf(), "pdf", { signal: controller.signal });
    controller.abort();
    await expect(task).rejects.toMatchObject({ code: "worker_failed" });
  });
});
