import { randomBytes } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import type { ChunkCrypto } from "./crypto";

const modulePath = "./retrieval";
const key = randomBytes(32).toString("hex");
const cipher = async () => new (await import("./crypto")).ChunkCrypto(key);

function chunkOf(crypto: ChunkCrypto, spec: { documentId: string; chunkIndex: number; blockIndex?: number; text: string }) {
  const blockIndex = spec.blockIndex ?? 1;
  const context = { documentId: spec.documentId, jobId: "job", blockIndex, chunkIndex: spec.chunkIndex };
  return { documentId: spec.documentId, jobId: "job", blockIndex, locatorType: "page" as const, locatorLabel: null,
    chunkIndex: spec.chunkIndex, filename: `${spec.documentId}.pdf`, textCipher: crypto.encrypt(spec.text, context) };
}

const sink = (keywordHits: unknown[], vectorHits: unknown[]) => ({
  keywordHits: vi.fn(async () => keywordHits),
  vectorHits: vi.fn(async () => vectorHits),
});

describe("RRF 融合排序", () => {
  it("两路都命中的片段排在前面且分数为名次倒数之和", async () => {
    const { reciprocalRankFusion } = await import(modulePath);
    const fused = reciprocalRankFusion([["a", "b"], ["a", "c"]]);
    expect(fused[0].key).toBe("a");
    expect(fused[0].score).toBeCloseTo(2 / 61, 12);
    expect(fused.map((entry: { key: string }) => entry.key)).toEqual(["a", "b", "c"]);
  });

  it("单路独有片段只计该路名次", async () => {
    const { reciprocalRankFusion, RRF_K } = await import(modulePath);
    const fused = reciprocalRankFusion([["only"]]);
    expect(fused).toEqual([{ key: "only", score: 1 / (RRF_K + 1) }]);
  });
});

describe("检索融合（双路召回 + RRF）", () => {
  it("两路共同命中的片段排首位，并带回引文信息与解密正文", async () => {
    const { retrieve } = await import(modulePath);
    const crypto = await cipher();
    const k1 = { ...chunkOf(crypto, { documentId: "doc-a", chunkIndex: 0, text: "alpha" }), similarity: 0.9 };
    const k2 = { ...chunkOf(crypto, { documentId: "doc-b", chunkIndex: 0, text: "beta" }), similarity: 0.8 };
    const v2 = { ...chunkOf(crypto, { documentId: "doc-b", chunkIndex: 0, text: "beta" }), distance: 0.1 };
    const v3 = { ...chunkOf(crypto, { documentId: "doc-c", chunkIndex: 0, text: "gamma" }), distance: 0.2 };
    const target = sink([k1, k2], [v2, v3]);
    const out = await retrieve(target as never, crypto, { query: "beta", embedding: Array(512).fill(0.1) });
    expect(out[0]).toMatchObject({ documentId: "doc-b", filename: "doc-b.pdf", blockIndex: 1, chunkIndex: 0, text: "beta" });
    expect(out.map((chunk: { text: string }) => chunk.text)).toEqual(["beta", "alpha", "gamma"]);
  });

  it("无查询嵌入时只走关键词路", async () => {
    const { retrieve, RECALL_PER_PATH } = await import(modulePath);
    const crypto = await cipher();
    const target = sink([{ ...chunkOf(crypto, { documentId: "doc-a", chunkIndex: 0, text: "命中" }), similarity: 1 }], []);
    await retrieve(target as never, crypto, { query: "命中", embedding: null });
    expect(target.vectorHits).not.toHaveBeenCalled();
    expect(target.keywordHits).toHaveBeenCalledWith({ query: "命中", documentId: null, limit: RECALL_PER_PATH });
  });

  it("空白查询直接返回空，不触发召回", async () => {
    const { retrieve } = await import(modulePath);
    const crypto = await cipher();
    const target = sink([], []);
    expect(await retrieve(target as never, crypto, { query: "   ", embedding: [0.1] })).toEqual([]);
    expect(target.keywordHits).not.toHaveBeenCalled();
    expect(target.vectorHits).not.toHaveBeenCalled();
  });

  it("透传文档作用域与每路候选数，并遵守最终条数上限", async () => {
    const { retrieve } = await import(modulePath);
    const crypto = await cipher();
    const target = sink(
      [1, 2, 3].map((index) => ({ ...chunkOf(crypto, { documentId: "doc-1", chunkIndex: index, text: `t${index}` }), similarity: index })),
      [{ ...chunkOf(crypto, { documentId: "doc-1", chunkIndex: 9, text: "t9" }), distance: 0.1 }],
    );
    const out = await retrieve(target as never, crypto, { query: "t", embedding: [0.1], documentId: "doc-1", perPath: 3, limit: 2 });
    expect(target.keywordHits).toHaveBeenCalledWith({ query: "t", documentId: "doc-1", limit: 3 });
    expect(target.vectorHits).toHaveBeenCalledWith({ embedding: [0.1], documentId: "doc-1", limit: 3 });
    expect(out).toHaveLength(2);
  });

  it("无法解密的片段被跳过，其余命中仍返回", async () => {
    const { retrieve } = await import(modulePath);
    const crypto = await cipher();
    const good = { ...chunkOf(crypto, { documentId: "doc-a", chunkIndex: 0, text: "ok" }), similarity: 1 };
    const bad = { ...chunkOf(crypto, { documentId: "doc-a", chunkIndex: 1, text: "x" }), similarity: 0.5, textCipher: randomBytes(30) };
    const out = await retrieve(sink([good, bad], []) as never, crypto, { query: "ok", embedding: null });
    expect(out.map((chunk: { text: string }) => chunk.text)).toEqual(["ok"]);
  });
});

describe("中文检索增强（覆盖率重排）", () => {
  it("中文按二元切分，同时保留拉丁/数字词", async () => {
    const { queryTokens, coverage } = await import(modulePath);
    expect(queryTokens("报销上限")).toEqual(["报销", "销上", "上限"]);
    expect(queryTokens("AI 简历")).toEqual(["ai", "简历"]);
    expect(queryTokens("  ")).toEqual([]);
    expect(coverage("报销上限", "本制度说明报销上限为 5000 元")).toBe(1);
    expect(coverage("报销上限", "与报销无关")).toBeCloseTo(1 / 3, 12);
    expect(coverage("报销上限", "")).toBe(0);
  });

  it("覆盖率重排把更贴合查询的片段提前", async () => {
    const { retrieve } = await import(modulePath);
    const crypto = await cipher();
    const weak = { ...chunkOf(crypto, { documentId: "doc-x", chunkIndex: 0, text: "与报销无关的内容" }), similarity: 0.9 };
    const strong = { ...chunkOf(crypto, { documentId: "doc-y", chunkIndex: 0, text: "报销上限为 5000 元" }), similarity: 0.5 };
    const out = await retrieve(sink([weak, strong], []) as never, crypto, { query: "报销上限", embedding: null });
    expect(out.map((chunk: { documentId: string }) => chunk.documentId)).toEqual(["doc-y", "doc-x"]);
  });
});
