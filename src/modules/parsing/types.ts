export type ParseStatus = "queued" | "running" | "succeeded" | "partial" | "no_text" | "failed" | "cancelled";
export type ParseErrorCode = "invalid_pdf" | "password_required" | "limit_exceeded" | "timeout" | "worker_failed" | "storage_failed";
export type ExtractedPage = { pageNumber: number; text: string; extractionStatus: "text" | "no_text" };
export type ParseJob = {
  id: string; documentId: string; status: ParseStatus; parserVersion: string;
  pageCount: number; progressPages: number; totalPages: number; attempts: number; errorCode: ParseErrorCode | null;
  updatedAt: string; completedAt: string | null;
};
export type Claim = ParseJob & { token: string; storageKey: string };
export type StoredPage = {
  documentId: string; jobId: string; pageNumber: number; textCiphertext: Buffer;
  textLength: number; extractionStatus: "text" | "no_text";
};
export type PageView = Pick<ExtractedPage, "pageNumber" | "text" | "extractionStatus"> & { textLength: number; jobId: string };
export const completed = (status: ParseStatus) => ["succeeded", "partial", "no_text"].includes(status);
