import { randomBytes } from "node:crypto";
import { describe, expect, it, vi } from "vitest";

const modulePath = "./indexing";
const key = randomBytes(32).toString("hex");
const crypto = async () => new (await import("./crypto")).ChunkCrypto(key);
const embedder = (embed: (texts: string[]) => Promise<number[][]>) => ({ model: "m", version: "v", dimensions: 512, embed });

function sink() {
  const batches: { chunks: { text: string; chunkIndex: number; embedding: number[] | null }[]; embeddingModel: string | null; embeddingVersion: string | null }[] = [];
  return { batches, replaceChunks: async (batch: (typeof batches)[number]) => { batches.push(batch); return true; } };
}

describe("解析成功后建立分块索引", () => {
  it("把分块与语义指纹一起落库", async () => {
    const { indexDocument } = await import(modulePath);
    const target = sink();
    const used = vi.fn(async (texts: string[]) => texts.map(() => Array(512).fill(0.2)));
    await indexDocument(target as never, await crypto(), embedder(used) as never,
      { documentId: "d", jobId: "j", blocks: [{ blockIndex: 1, text: "第一段\n\n第二段" }] });
    expect(target.batches).toHaveLength(1);
    expect(target.batches[0].chunks.map((chunk) => chunk.text)).toEqual(["第一段\n第二段"]);
    expect(target.batches[0].chunks[0].embedding).toHaveLength(512);
    expect(target.batches[0]).toMatchObject({ embeddingModel: "m", embeddingVersion: "v" });
  });

  it("嵌入失败时降级为纯关键词，正文分块仍落库", async () => {
    const { indexDocument } = await import(modulePath);
    const target = sink();
    await indexDocument(target as never, await crypto(),
      embedder(async () => { throw new Error("no model"); }) as never,
      { documentId: "d", jobId: "j", blocks: [{ blockIndex: 1, text: "仅关键词" }] });
    expect(target.batches[0].chunks[0]).toMatchObject({ text: "仅关键词", embedding: null });
    expect(target.batches[0]).toMatchObject({ embeddingModel: null, embeddingVersion: null });
  });

  it("无文字页不产生分块也不调用模型", async () => {
    const { indexDocument } = await import(modulePath);
    const target = sink();
    const used = vi.fn(async () => []);
    await indexDocument(target as never, await crypto(), embedder(used) as never,
      { documentId: "d", jobId: "j", blocks: [{ blockIndex: 1, text: "   " }] });
    expect(target.batches[0].chunks).toEqual([]);
    expect(used).not.toHaveBeenCalled();
  });

  it("大文档分批调用模型", async () => {
    const { indexDocument, EMBEDDING_BATCH } = await import(modulePath);
    const target = sink();
    const used = vi.fn(async (texts: string[]) => texts.map(() => Array(512).fill(0.1)));
    await indexDocument(target as never, await crypto(), embedder(used) as never,
      { documentId: "d", jobId: "j", blocks: [{ blockIndex: 1, text: "字".repeat(20000) }] });
    expect(target.batches[0].chunks.length).toBeGreaterThan(EMBEDDING_BATCH);
    expect(used.mock.calls.length).toBeGreaterThan(1);
    expect(used.mock.calls.every(([texts]) => texts.length <= EMBEDDING_BATCH)).toBe(true);
  });
});
