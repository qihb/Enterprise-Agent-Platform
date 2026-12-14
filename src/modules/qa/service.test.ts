import { randomUUID } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import type { DocumentView } from "../documents/types";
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
const view = (filename: string): DocumentView => ({
  id: randomUUID(), filename, sizeBytes: 100, createdAt: "2026-12-13T00:00:00.000Z",
  status: "stored", cleanupPending: false,
  parseStatus: null, parseProgress: 0, parseTotal: 0, parseError: null,
});
// 默认没有可见资料；需要验证清单能力时再显式注入。
const noDocuments = async () => [] as DocumentView[];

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
  it("跨库问答命中时返回 L0 片段，并记录范围为空（跨库）与命中的能力", async () => {
    const { QaService } = await import(modulePath);
    const store = sink();
    const result = await new QaService(store, crypto, embedder(), null, noDocuments).ask({ question: "苹果" });
    expect(result).toMatchObject({ level: "l0", found: true });
    expect(result.citations[0]).toMatchObject({ filename: "手册.pdf", pageNumber: 1 });
    expect(store.recordQuery).toHaveBeenCalledWith(null, "qa.answer");
  });

  it("跨库提问命中「列出资料」意图时走清单能力，不触发正文检索", async () => {
    const { QaService } = await import(modulePath);
    const store = sink();
    const result = await new QaService(store, crypto, embedder(), null, async () => [view("手册.pdf")])
      .ask({ question: "我有哪些资料" });
    expect(result).toMatchObject({ level: "l0", found: true });
    expect(result.answer).toContain("手册.pdf");
    expect(store.keywordHits).not.toHaveBeenCalled();
    expect(store.vectorHits).not.toHaveBeenCalled();
    expect(store.recordQuery).toHaveBeenCalledWith(null, "documents.list");
  });

  it("跨库提问命中「解析状态」快路径时走元数据查询，不触发正文检索", async () => {
    const { QaService } = await import(modulePath);
    const store = sink();
    const result = await new QaService(store, crypto, embedder(), null, async () => [view("手册.pdf")])
      .ask({ question: "解析状态怎么样" });
    expect(result).toMatchObject({ level: "l0", found: true, source: "documents.query" });
    expect(result.answer).toContain("手册.pdf");
    expect(store.keywordHits).not.toHaveBeenCalled();
    expect(store.recordQuery).toHaveBeenCalledWith(null, "documents.query");
  });

  it("带历史追问时把对话交给模型，并采用改写后的问题检索", async () => {
    const { QaService } = await import(modulePath);
    const store = sink();
    const model = { model: "m", complete: vi.fn(async () => '{"capability":"qa.answer","confidence":0.9,"rewrite":"谢莺的工作经历"}') };
    const result = await new QaService(store, crypto, embedder(), model, noDocuments).ask({
      question: "那第二份呢",
      history: [{ role: "user", content: "我有哪些资料" }, { role: "assistant", content: "共 4 份资料" }],
    });
    expect(store.keywordHits).toHaveBeenCalledWith(expect.objectContaining({ query: "谢莺的工作经历" }));
    expect(result).toMatchObject({ source: "qa.answer" });
  });

  it("模型判定意图不明确时走澄清，不检索正文", async () => {
    const { QaService } = await import(modulePath);
    const store = sink();
    const model = { model: "m", complete: vi.fn(async () => "不知道") };
    const result = await new QaService(store, crypto, embedder(), model, noDocuments).ask({ question: "你几岁了" });
    expect(result).toMatchObject({ found: false, reason: "need_clarify", source: "agent.clarify" });
    expect(store.keywordHits).not.toHaveBeenCalled();
  });

  it("单文档问答先确认可见性，不可见即按不存在处理且不检索", async () => {
    const { QaService } = await import(modulePath);
    const store = sink({ canRead: vi.fn(async () => false) });
    await expect(new QaService(store, crypto, embedder(), null, noDocuments).ask({ question: "苹果", documentId }))
      .rejects.toMatchObject({ code: "not_found" });
    expect(store.keywordHits).not.toHaveBeenCalled();
    expect(store.recordQuery).not.toHaveBeenCalled();
  });

  it("单文档提问即使命中「列出资料」问法也仍走资料问答", async () => {
    const { QaService } = await import(modulePath);
    const store = sink();
    const lister = vi.fn(async () => [view("手册.pdf")]);
    const result = await new QaService(store, crypto, embedder(), null, lister)
      .ask({ question: "有哪些文件", documentId });
    expect(result.found).toBe(true);
    expect(lister).not.toHaveBeenCalled();
    expect(store.recordQuery).toHaveBeenCalledWith(documentId, "qa.answer");
  });

  it("非法文档编号按不存在处理", async () => {
    const { QaService } = await import(modulePath);
    const store = sink();
    await expect(new QaService(store, crypto, embedder(), null, noDocuments).ask({ question: "苹果", documentId: "not-a-uuid" }))
      .rejects.toMatchObject({ code: "not_found" });
    expect(store.canRead).not.toHaveBeenCalled();
  });

  it.each([["空问题", ""], ["超长问题", "甲".repeat(201)]])("拒绝%s", async (_name, question) => {
    const { QaService } = await import(modulePath);
    await expect(new QaService(sink(), crypto, embedder(), null, noDocuments).ask({ question }))
      .rejects.toMatchObject({ code: "invalid_query" });
  });

  it("查询嵌入失败降级为纯关键词路，仍能返回结果", async () => {
    const { QaService } = await import(modulePath);
    const store = sink();
    const failing = embedder(vi.fn(async () => { throw new Error("model down"); }));
    const result = await new QaService(store, crypto, failing, null, noDocuments).ask({ question: "苹果" });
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
    // 先由路由器选定 qa.answer，再由 L1 生成答案；同一模型按系统提示区分两次调用。
    const model = { model: "m", complete: vi.fn(async (messages: { content: string }[]) =>
      messages[0].content.includes("意图路由器") ? '{"capability":"qa.answer","confidence":0.9}' : "根据资料 [1]，苹果。") };
    const result = await new QaService(store, crypto, embedder(), model, noDocuments).ask({ question: "苹果是什么" });
    expect(model.complete).toHaveBeenCalledTimes(2);
    expect(result).toMatchObject({ level: "l1", found: true, answer: "根据资料 [1]，苹果。", source: "qa.answer" });
    expect(store.recordQuery).toHaveBeenCalledWith(null, "qa.answer");
  });
});
