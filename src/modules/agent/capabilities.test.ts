import { randomUUID } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import type { DocumentView } from "../documents/types";
import { listDocumentsCapability, qaAnswerCapability } from "./capabilities";

const view = (filename: string): DocumentView => ({
  id: randomUUID(), filename, sizeBytes: 100, createdAt: "2026-12-13T00:00:00.000Z",
  status: "stored", cleanupPending: false,
  parseStatus: null, parseProgress: 0, parseTotal: 0, parseError: null,
});

describe("能力", () => {
  it("列出资料：把可见文件整理成清单式回答", async () => {
    const capability = listDocumentsCapability(async () => [view("a.pdf"), view("b.pdf")]);
    const result = await capability.run({ question: "有哪些资料", documentId: null });
    expect(result).toMatchObject({ level: "l0", found: true });
    expect(result.answer).toContain("共 2 份资料");
    expect(result.answer).toContain("[1] a.pdf");
    expect(result.answer).toContain("[2] b.pdf");
    expect(result.citations).toEqual([]);
  });

  it("列出资料：没有可见文件时明确回「未找到」", async () => {
    const capability = listDocumentsCapability(async () => []);
    await expect(capability.run({ question: "有哪些资料", documentId: null }))
      .resolves.toMatchObject({ found: false, answer: null });
  });

  it("资料问答：沿用传入的执行逻辑并回传其结果", async () => {
    const run = vi.fn(async () => ({ level: "l0" as const, found: true, answer: "片段", citations: [] }));
    const capability = qaAnswerCapability(run);
    await expect(capability.run({ question: "苹果", documentId: null })).resolves.toMatchObject({ answer: "片段" });
    expect(run).toHaveBeenCalledWith({ question: "苹果", documentId: null });
  });
});
