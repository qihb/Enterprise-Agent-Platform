import { describe, expect, it } from "vitest";

const modulePath = "./taxonomy";

describe("资料类型自动打标", () => {
  it("按文件名关键词判定类型，未命中返回 null 而不硬凑「其他」", async () => {
    const { classifyDocument } = await import(modulePath);
    expect(classifyDocument("2024年度采购合同.pdf")).toBe("合同");
    expect(classifyDocument("张三-应聘简历.pdf")).toBe("简历");
    expect(classifyDocument("报销管理制度.pdf")).toBe("制度");
    expect(classifyDocument("用户操作手册.pdf")).toBe("手册");
    expect(classifyDocument("季度经营报告.pdf")).toBe("报告");
    expect(classifyDocument("会议纪要-1201.pdf")).toBe("纪要");
    expect(classifyDocument("扫描件-001.pdf")).toBeNull();
  });

  it("受控词表校验只接受已知类型", async () => {
    const { isDocumentType, DOCUMENT_TYPES } = await import(modulePath);
    expect(DOCUMENT_TYPES).toContain("其他");
    expect(isDocumentType("合同")).toBe(true);
    expect(isDocumentType("随意")).toBe(false);
    expect(isDocumentType(1)).toBe(false);
    expect(isDocumentType(null)).toBe(false);
  });
});
