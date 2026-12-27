import { describe, expect, it } from "vitest";

const modulePath = "./chunking";

describe("页内分块策略", () => {
  it("空白正文不产生分块", async () => {
    const { chunkPage } = await import(modulePath);
    expect(chunkPage("   \n\n \t ")).toEqual([]);
    expect(chunkPage("")).toEqual([]);
  });

  it("短正文保持为单块且不丢字", async () => {
    const { chunkPage } = await import(modulePath);
    expect(chunkPage("第一段\n\n第二段", { maxChars: 100 })).toEqual(["第一段\n第二段"]);
  });

  it("超长段落按上限硬切，每块不超上限", async () => {
    const { chunkPage } = await import(modulePath);
    const chunks = chunkPage("甲".repeat(25), { maxChars: 10, overlapChars: 0 });
    expect(chunks.map((chunk: string) => [...chunk].length)).toEqual([10, 10, 5]);
    expect(chunks.join("")).toBe("甲".repeat(25));
  });

  it("相邻块带重叠，重叠取自上一块尾部", async () => {
    const { chunkPage } = await import(modulePath);
    const chunks = chunkPage("一二三四五六七八九十".repeat(3), { maxChars: 10, overlapChars: 3 });
    expect(chunks.length).toBeGreaterThan(1);
    for (const chunk of chunks) expect([...chunk].length).toBeLessThanOrEqual(10);
    // 第二块以第一块末尾三字开头
    expect(chunks[1].startsWith([...chunks[0]].slice(-3).join(""))).toBe(true);
  });

  it("跨块分配全局连续块序，块号随行", async () => {
    const { chunkBlocks } = await import(modulePath);
    const chunks = chunkBlocks([
      { blockIndex: 1, text: "甲".repeat(12) },
      { blockIndex: 2, text: "乙".repeat(12) },
    ], { maxChars: 10, overlapChars: 0 });
    expect(chunks.map((chunk: { chunkIndex: number }) => chunk.chunkIndex)).toEqual([0, 1, 2, 3]);
    expect(chunks.map((chunk: { blockIndex: number }) => chunk.blockIndex)).toEqual([1, 1, 2, 2]);
  });

  it("默认上限为 400 字，长文被切成多块", async () => {
    const { chunkPage, CHUNK_MAX_CHARS } = await import(modulePath);
    expect(CHUNK_MAX_CHARS).toBe(400);
    const chunks = chunkPage("段落".repeat(300));
    expect(chunks.length).toBeGreaterThan(1);
    for (const chunk of chunks) expect([...chunk].length).toBeLessThanOrEqual(400);
  });
});
