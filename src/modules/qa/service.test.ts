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
  status: "stored", cleanupPending: false, documentType: null,
  parseStatus: "succeeded", parseProgress: 2, parseTotal: 2, parseError: null,
});
// 默认没有可见资料；需要验证清单能力时再显式注入。
const noDocuments = async () => [] as DocumentView[];

function sink(overrides: Partial<QaSink> = {}) {
  const base: QaSink = {
    keywordHits: vi.fn(async () => [{ ...hit(0, 1, "苹果香蕉"), similarity: 0.9 }]),
    vectorHits: vi.fn(async () => [{ ...hit(0, 1, "苹果香蕉"), distance: 0.1 }]),
    canRead: vi.fn(async () => true),
    pageHits: vi.fn(async () => []),
    recordQuery: vi.fn(async () => undefined),
  };
  return Object.assign(base, overrides);
}

describe("问答服务（统一入口）", () => {
  it("跨库问答命中时返回 L0 片段，并记录范围为空（跨库）与统一来源", async () => {
    const { QaService } = await import(modulePath);
    const store = sink();
    const result = await new QaService(store, crypto, embedder(), null, noDocuments).ask({ question: "苹果" });
    expect(result).toMatchObject({ level: "l0", found: true, source: "agent.ask" });
    expect(result.citations[0]).toMatchObject({ filename: "手册.pdf", pageNumber: 1 });
    expect(store.recordQuery).toHaveBeenCalledWith(null, "agent.ask", { modelCalls: 0, toolCalls: 0, citations: 1 });
  });

  it("清单类问题也走同一条路：资料清单随问随带，不再是单选能力", async () => {
    const { QaService } = await import(modulePath);
    const store = sink();
    const result = await new QaService(store, crypto, embedder(), null, async () => [view("手册.pdf")]).ask({ question: "我有哪些资料" });
    expect(result).toMatchObject({ level: "l0", found: true, source: "agent.ask" });
    expect(result.answer).toContain("- 手册.pdf · 解析完成（2/2 页）");
    expect(store.recordQuery).toHaveBeenCalledWith(null, "agent.ask", { modelCalls: 0, toolCalls: 0, citations: 1 });
  });

  it("配置了模型时由一次归纳作答，不问「能力」", async () => {
    const { QaService } = await import(modulePath);
    const store = sink({ vectorHits: vi.fn(async () => []) });
    const model = { model: "m", complete: vi.fn(async () => "根据资料 [1]，苹果。") };
    const result = await new QaService(store, crypto, embedder(), model, noDocuments).ask({ question: "苹果是什么" });
    expect(model.complete).toHaveBeenCalledTimes(1);
    expect(result).toMatchObject({ level: "l1", found: true, answer: "根据资料 [1]，苹果。", source: "agent.ask" });
    expect(store.recordQuery).toHaveBeenCalledWith(null, "agent.ask", { modelCalls: 1, toolCalls: 0, citations: 1 });
  });

  it("带历史追问时把对话交给模型", async () => {
    const { QaService } = await import(modulePath);
    const store = sink();
    const model = { model: "m", complete: vi.fn(async () => "第二份是谢莺-前端工程师-4年.pdf。") };
    await new QaService(store, crypto, embedder(), model, noDocuments).ask({
      question: "那第二份呢",
      history: [{ role: "user", content: "我有哪些资料" }, { role: "assistant", content: "共 4 份资料" }],
    });
    const [messages] = (model.complete as ReturnType<typeof vi.fn>).mock.calls[0] as [{ content: string }[]];
    expect(messages[1].content).toContain("最近对话：");
    expect(messages[1].content).toContain("那第二份呢");
  });

  it("单文档问答先确认可见性，不可见即按不存在处理且不检索", async () => {
    const { QaService } = await import(modulePath);
    const store = sink({ canRead: vi.fn(async () => false) });
    await expect(new QaService(store, crypto, embedder(), null, noDocuments).ask({ question: "苹果", documentId }))
      .rejects.toMatchObject({ code: "not_found" });
    expect(store.keywordHits).not.toHaveBeenCalled();
    expect(store.recordQuery).not.toHaveBeenCalled();
  });

  it("单文档提问把范围锁定到该份资料的元数据", async () => {
    const { QaService } = await import(modulePath);
    const store = sink();
    const target = view("员工手册.pdf");
    const result = await new QaService(store, crypto, embedder(), null, async () => [view("其他.pdf"), target])
      .ask({ question: "有哪些文件", documentId: target.id });
    expect(result.found).toBe(true);
    expect(result.answer).toContain("员工手册.pdf");
    expect(result.answer).not.toContain("其他.pdf");
    expect(store.recordQuery).toHaveBeenCalledWith(target.id, "agent.ask", { modelCalls: 0, toolCalls: 0, citations: 1 });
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

  it("库里没有任何可见资料且无命中时回未找到", async () => {
    const { QaService } = await import(modulePath);
    const store = sink({ keywordHits: vi.fn(async () => []), vectorHits: vi.fn(async () => []) });
    const model = { model: "m", complete: vi.fn(async () => "不应被调用") };
    const result = await new QaService(store, crypto, embedder(), model, noDocuments).ask({ question: "苹果" });
    expect(result).toMatchObject({ level: "l0", found: false, reason: "no_match" });
    expect(model.complete).not.toHaveBeenCalled();
  });

  it("未批准外发或受限资料阻止调用外部模型与外部嵌入接口，并降级为本地回答且记录拦截审计", async () => {
    const { QaService } = await import(modulePath);
    const recordExternalBlocked = vi.fn(async () => undefined);
    const store = sink({ recordExternalBlocked });
    const model = { model: "m", complete: vi.fn(async () => "绝不应被外发") };
    const externalEmbed = vi.fn(async () => [[0.1, 0.2]]);
    const unapproved = { ...view("内部机密.pdf"), id: documentId, classification: "internal" as const, externalAllowed: false };

    const blocked = await new QaService(
      store, crypto, embedder(externalEmbed), model, async () => [unapproved], { externalEmbedding: true },
    ).ask({ question: "苹果", documentId });
    expect(model.complete).not.toHaveBeenCalled();
    expect(externalEmbed).not.toHaveBeenCalled();
    expect(blocked).toMatchObject({ level: "l0", found: true, externalBlocked: true });
    expect(recordExternalBlocked).toHaveBeenCalledTimes(1);

    // 即使 externalAllowed=true，只要密级为 restricted 也绝不外发
    const restricted = { ...unapproved, classification: "restricted" as const, externalAllowed: true };
    const blockedRestricted = await new QaService(
      store, crypto, embedder(externalEmbed), model, async () => [restricted], { externalEmbedding: true },
    ).ask({ question: "苹果", documentId });
    expect(model.complete).not.toHaveBeenCalled();
    expect(blockedRestricted.externalBlocked).toBe(true);

    // 获准外发的普通内部资料允许调用模型
    const approved = { ...unapproved, classification: "internal" as const, externalAllowed: true };
    const ok = await new QaService(
      store, crypto, embedder(externalEmbed), model, async () => [approved], { externalEmbedding: true },
    ).ask({ question: "苹果", documentId });
    expect(model.complete).toHaveBeenCalledTimes(1);
    expect(externalEmbed).toHaveBeenCalledTimes(1);
    expect(ok).toMatchObject({ level: "l1", found: true });
    expect(ok.externalBlocked).toBeUndefined();
  });
});
