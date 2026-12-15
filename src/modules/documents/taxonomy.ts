// 资料类型：代码维护的受控词表，落库只做长度校验。
// 解析完成后按文件名自动打标，用户可在列表中人工修正；未命中即不标注类型。
export const DOCUMENT_TYPES = ["合同", "简历", "制度", "手册", "报告", "方案", "纪要", "发票", "其他"] as const;
export type DocumentType = (typeof DOCUMENT_TYPES)[number];

// 关键词按优先级排列：越具体的类型越靠前，命中即止。
const RULES: readonly { type: DocumentType; keywords: readonly string[] }[] = [
  { type: "合同", keywords: ["合同", "协议", "contract", "agreement"] },
  { type: "简历", keywords: ["简历", "履历", "resume"] },
  { type: "制度", keywords: ["制度", "规范", "办法", "规定", "policy"] },
  { type: "手册", keywords: ["手册", "指南", "说明书", "manual", "guide"] },
  { type: "报告", keywords: ["报告", "report"] },
  { type: "方案", keywords: ["方案", "计划", "规划", "proposal", "plan"] },
  { type: "纪要", keywords: ["纪要", "会议", "minutes"] },
  { type: "发票", keywords: ["发票", "票据", "invoice", "receipt"] },
];

// 依据文件名推断类型；未命中返回 null（不硬凑「其他」，由用户按需人工指定）。
export function classifyDocument(filename: string): DocumentType | null {
  const name = filename.toLowerCase();
  for (const rule of RULES) {
    if (rule.keywords.some((keyword) => name.includes(keyword))) return rule.type;
  }
  return null;
}

export function isDocumentType(value: unknown): value is DocumentType {
  return typeof value === "string" && (DOCUMENT_TYPES as readonly string[]).includes(value);
}
