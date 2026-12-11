import { randomUUID } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import { ChunkCrypto } from "./crypto";
import type { QaSink } from "./service";

const modulePath = "./service";
const crypto = new ChunkCrypto("a".repeat(64));
const jobId = randomUUID();
const documentId = randomUUID();
const hit = (chunkIndex: number, pageNumber: number, text: string) => ({
  documentId, jobId, pageNumber, chunkIndex, filename: "手册.pdf",
  textCipher: crypto.encrypt(text, { documentId, jobId, pageNumber, chunkIndex }),
});
const embedder = (embed = vi.fn(async () => [[0.1, 0.2]])) => ({ model: "m", version: "v", dimensions: 2, embed });

function sink(overrides: Partial<QaSink> = {}) {
  const base: QaSink = {
    keywordHits: vi.fn(async () => [{ ...hit(0, 1, "苹果香蕉"), similarity: 0.9 }]),
    vectorHits: vi.fn(async () => [{ ...hit(0, 1, "苹果香蕉"), distance: 0.1 }]),
    canRead: vi.fn(async () => true),
    recordQuery: vi.fn(async () => undefined),
  };
  return Object.assign(base, overrides);
}

describe("问答服务", () => {
  it("跨库问答命中时返回 L0 片段，并记录范围为空（跨库）的审计", async () => {
    const { QaService } = await import(modulePath);
    const store = sink();
    const result = await new QaService(store, crypto, embedder(), null).ask({ question: "苹果" });
    expect(result).toMatchObject({ level: "l0", found: true });
    expect(result.citations[0]).toMatchObject({ filename: "手册.pdf", pageNumber: 1 });
    expect(store.recordQuery).toHaveBeenCalledWith(null);
  });

  it("单文档问答先确认可见性，不可见即按不存在处理且不检索", async () => {
    const { QaService } = await import(modulePath);
    const store = sink({ canRead: vi.fn(async () => false) });
    await expect(new QaService(store, crypto, embedder(), null).ask({ question: "苹果", documentId }))
      .rejects.toMatchObject({ code: "not_found" });
    expect(store.keywordHits).not.toHaveBeenCalled();
    expect(store.recordQuery).not.toHaveBeenCalled();
  });

  it("非法文档编号按不存在处理", async () => {
    const { QaService } = await import(modulePath);
    const store = sink();
    await expect(new QaService(store, crypto, embedder(), null).ask({ question: "苹果", documentId: "not-a-uuid" }))
      .rejects.toMatchObject({ code: "not_found" });
    expect(store.canRead).not.toHaveBeenCalled();
  });

  it.each([["空问题", ""], ["超长问题", "甲".repeat(201)]])("拒绝%s", async (_name, question) => {
    const { QaService } = await import(modulePath);
    await expect(new QaService(sink(), crypto, embedder(), null).ask({ question }))
      .rejects.toMatchObject({ code: "invalid_query" });
  });

  it("查询嵌入失败降级为纯关键词路，仍能返回结果", async () => {
    const { QaService } = await import(modulePath);
    const store = sink();
    const failing = embedder(vi.fn(async () => { throw new Error("model down"); }));
    const result = await new QaService(store, crypto, failing, null).ask({ question: "苹果" });
    expect(result.found).toBe(true);
    expect(store.vectorHits).not.toHaveBeenCalled();
    expect(store.keywordHits).toHaveBeenCalledTimes(1);
  });

  it("低置信命中且配置了 LLM 时切换到 L1 生成", async () => {
    const { QaService } = await import(modulePath);
    const store = sink({
      keywordHits: vi.fn(async () => [{ ...hit(0, 1, "苹果"), similarity: 0.9 }]),
      vectorHits: vi.fn(async () => []),
    });
    const model = { model: "m", complete: vi.fn(async () => "根据资料 [1]，苹果。") };
    const result = await new QaService(store, crypto, embedder(), model).ask({ question: "苹果是什么" });
    expect(model.complete).toHaveBeenCalledTimes(1);
    expect(result).toMatchObject({ level: "l1", found: true, answer: "根据资料 [1]，苹果。" });
    expect(store.recordQuery).toHaveBeenCalledWith(null);
  });
});
