import { describe, expect, it } from "vitest";

const modulePath = "./text.mjs";
describe("纯文本按行提取", () => {
  it("每行一块，行号与原文一致，末尾换行不多出行", async () => {
    const { extractText } = await import(modulePath);
    const blocks = await extractText(Buffer.from("第一行\n第二行\n\n第四行\n"));
    expect(blocks).toMatchObject([
      { blockIndex: 1, locatorType: "line", locatorLabel: null, text: "第一行", extractionStatus: "text" },
      { blockIndex: 2, locatorType: "line", locatorLabel: null, text: "第二行", extractionStatus: "text" },
      { blockIndex: 3, locatorType: "line", locatorLabel: null, text: "", extractionStatus: "no_text" },
      { blockIndex: 4, locatorType: "line", locatorLabel: null, text: "第四行", extractionStatus: "text" },
    ]);
  });
  it("去 BOM、兼容 CRLF，仅含空白的行按空行处理", async () => {
    const { extractText } = await import(modulePath);
    const blocks = await extractText(Buffer.from("\ufeffA\r\n   \r\nB"));
    expect(blocks).toMatchObject([
      { blockIndex: 1, text: "A", extractionStatus: "text" },
      { blockIndex: 2, text: "", extractionStatus: "no_text" },
      { blockIndex: 3, text: "B", extractionStatus: "text" },
    ]);
  });
  it("空文件保留一行无正文块，超行数明确拒绝", async () => {
    const { extractText } = await import(modulePath);
    expect(await extractText(Buffer.from(""))).toMatchObject([
      { blockIndex: 1, locatorType: "line", locatorLabel: null, text: "", extractionStatus: "no_text" },
    ]);
    await expect(extractText(Buffer.from("a\nb\nc\n"), { maxBlocks: 2 }))
      .rejects.toMatchObject({ code: "limit_exceeded", pages: 3 });
  });
});
