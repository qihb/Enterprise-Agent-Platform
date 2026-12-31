export type ParseStatus = "queued" | "running" | "succeeded" | "partial" | "no_text" | "failed" | "cancelled";
export type ParseErrorCode = "invalid_pdf" | "password_required" | "limit_exceeded" | "timeout" | "worker_failed" | "storage_failed";
export type SourceType = "pdf" | "docx" | "md" | "txt" | "xlsx";
// 通用「定位符」：把原先的「页」泛化为块。PDF 块 = 页（'page'）；DOCX / Markdown 块 = 一个标题及其下属段落（'heading'）或独立段落（'paragraph'）；
// 纯文本块 = 一行（'line'）；Excel 块 = 一个工作表（区间）（'sheet'）。
export type LocatorType = "page" | "heading" | "paragraph" | "line" | "sheet";
export type Locator = { blockIndex: number; locatorType: LocatorType; locatorLabel: string | null };
export type ExtractedBlock = Locator & { text: string; extractionStatus: "text" | "no_text" };
export type ParseJob = {
  id: string; documentId: string; status: ParseStatus; parserVersion: string;
  pageCount: number; progressPages: number; totalPages: number; attempts: number; errorCode: ParseErrorCode | null;
  updatedAt: string; completedAt: string | null;
};
export type Claim = ParseJob & { token: string; storageKey: string; sourceType: SourceType };
export type StoredBlock = {
  documentId: string; jobId: string; blockIndex: number; locatorType: LocatorType; locatorLabel: string | null;
  textCiphertext: Buffer; textLength: number; extractionStatus: "text" | "no_text";
};
export type BlockView = Pick<ExtractedBlock, "blockIndex" | "locatorType" | "locatorLabel" | "text" | "extractionStatus">
  & { textLength: number; jobId: string };
export const completed = (status: ParseStatus) => ["succeeded", "partial", "no_text"].includes(status);

// 块数上限：与迁移 015 的 block_index CHECK 1..5000 对齐。
export const MAX_BLOCKS = 5000;
