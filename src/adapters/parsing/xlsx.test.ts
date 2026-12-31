import { createRequire } from "node:module";
import { describe, expect, it } from "vitest";

const XLSX = createRequire(import.meta.url)("xlsx");
const modulePath = "./xlsx.mjs";

// 现场生成内存工作簿作为夹具，不使用任何真实资料内容。
function sampleXlsx(sheets: Record<string, (string | number)[][]>) {
  const workbook = XLSX.utils.book_new();
  for (const [name, rows] of Object.entries(sheets)) {
    XLSX.utils.book_append_sheet(workbook, XLSX.utils.aoa_to_sheet(rows), name);
  }
  return Buffer.from(XLSX.write(workbook, { type: "buffer", bookType: "xlsx" }));
}

describe("Excel 按工作表提取", () => {
  it("按工作表提取单元格，标签带工作表名与单元格范围", async () => {
    const { extractXlsx } = await import(modulePath);
    const blocks = await extractXlsx(sampleXlsx({ Sheet1: [["姓名", "年龄"], ["张三", 30]] }));
    expect(blocks).toMatchObject([
      { blockIndex: 1, locatorType: "sheet", locatorLabel: "Sheet1!A1:B2", text: "姓名\t年龄\n张三\t30", extractionStatus: "text" },
    ]);
  });
  it("超过 500 行的表按行带切分，每块标注对应范围", async () => {
    const { extractXlsx } = await import(modulePath);
    const rows = Array.from({ length: 501 }, (_, i) => [`行${i + 1}`]);
    const blocks = await extractXlsx(sampleXlsx({ 数据: rows }));
    expect(blocks).toHaveLength(2);
    expect(blocks[0]).toMatchObject({ blockIndex: 1, locatorType: "sheet", locatorLabel: "数据!A1:A500" });
    expect(blocks[0].text.split("\n")).toHaveLength(500);
    expect(blocks[1]).toMatchObject({ blockIndex: 2, locatorType: "sheet", locatorLabel: "数据!A501", text: "行501" });
  });
  it("空工作簿保留无正文块，损坏文件明确失败，超块数明确拒绝", async () => {
    const { extractXlsx } = await import(modulePath);
    expect(await extractXlsx(sampleXlsx({ Sheet1: [[""]] }))).toMatchObject([
      { blockIndex: 1, locatorType: "sheet", locatorLabel: "工作表", text: "", extractionStatus: "no_text" },
    ]);
    await expect(extractXlsx(Buffer.from("not an xlsx"))).rejects.toMatchObject({ code: "invalid_pdf" });
    await expect(extractXlsx(sampleXlsx({ Sheet1: [["a"]], Sheet2: [["b"]] }), { maxBlocks: 1 }))
      .rejects.toMatchObject({ code: "limit_exceeded", pages: 2 });
  });
});
