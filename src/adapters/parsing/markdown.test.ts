import { describe, expect, it } from "vitest";
import type { ExtractedBlock } from "../../modules/parsing/types";

const modulePath = "./markdown.mjs";
describe("Markdown 分节提取", () => {
  it("按标题分节，标题块带标签，无标题段落各自成块", async () => {
    const { extractMarkdown } = await import(modulePath);
    const blocks = await extractMarkdown(Buffer.from("开头段落\n\n# 标题一\n\n第一段\n\n## 标题二\n\n第二段\n"));
    expect(blocks).toMatchObject([
      { blockIndex: 1, locatorType: "paragraph", locatorLabel: null, text: "开头段落" },
      { blockIndex: 2, locatorType: "heading", locatorLabel: "标题一", text: "标题一\n\n第一段" },
      { blockIndex: 3, locatorType: "heading", locatorLabel: "标题二", text: "标题二\n\n第二段" },
    ]);
    expect(blocks.every((block: ExtractedBlock) => block.extractionStatus === "text")).toBe(true);
  });
  it("识别 Setext 标题，且围栏代码块内的 # 不当标题", async () => {
    const { extractMarkdown } = await import(modulePath);
    const setext = await extractMarkdown(Buffer.from("主标题\n===\n\n正文\n"));
    expect(setext).toMatchObject([{ locatorType: "heading", locatorLabel: "主标题", text: "主标题\n\n正文" }]);
    const fenced = await extractMarkdown(Buffer.from("# 标题\n\n```\n# 不是标题\n```\n"));
    expect(fenced).toHaveLength(1);
    expect(fenced[0]).toMatchObject({ locatorType: "heading", locatorLabel: "标题" });
    expect(fenced[0].text).toContain("# 不是标题");
  });
  it("空文档保留一个无正文块，超块数明确拒绝", async () => {
    const { extractMarkdown } = await import(modulePath);
    expect(await extractMarkdown(Buffer.from("   \n\n"))).toMatchObject([
      { blockIndex: 1, locatorType: "paragraph", locatorLabel: null, text: "", extractionStatus: "no_text" },
    ]);
    await expect(extractMarkdown(Buffer.from("# a\n\n# b\n\n# c\n"), { maxBlocks: 2 }))
      .rejects.toMatchObject({ code: "limit_exceeded", pages: 3 });
  });
});
