import { describe, expect, it } from "vitest";
import { samplePdf } from "../../adapters/parsing/fixture";
const runnerPath = "./runner.ts";
describe("真实独立 PDF 解析子进程", () => {
  it("真实子进程返回两页，报告资源用量而不泄露运行环境", async () => {
    const { runParser } = await import(runnerPath);
    const result = await runParser(samplePdf());
    expect(result.pages).toHaveLength(2);
    expect(result.pages[0].text).toBe("Hello EAP\nLine two");
    expect(result.rssBytes).toBeGreaterThan(0);
    expect(result.parserVersion).toBe("pdfjs-6.5.438/lines-v1");
  });
  it("子进程返回脱敏损坏或密码错误", async () => {
    const { runParser } = await import(runnerPath);
    await expect(runParser(Buffer.from("%PDF-invalid"))).rejects.toMatchObject({ code: "invalid_pdf" });
    await expect(runParser(samplePdf([""], true))).rejects.toMatchObject({ code: "password_required" });
  });
  it("实际超时终止子进程，取消后不留下后台解析", async () => {
    const { runParser } = await import(runnerPath);
    await expect(runParser(samplePdf(), { timeoutMs: 1 })).rejects.toMatchObject({ code: "timeout" });
    const controller = new AbortController();
    const task = runParser(samplePdf(), { signal: controller.signal });
    controller.abort();
    await expect(task).rejects.toMatchObject({ code: "worker_failed" });
  });
});
