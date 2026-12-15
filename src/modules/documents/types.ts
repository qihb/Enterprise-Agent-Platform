import type { SavedFile } from "../../adapters/storage/local";
import type { ParseErrorCode, ParseStatus } from "../parsing/types";

export type DocumentStatus = "stored" | "deleted";
export type DocumentRecord = SavedFile & {
  filename: string;
  ownerId: string;
  createdAt: string;
  updatedAt: string;
  deletedAt: string | null;
  status: DocumentStatus;
  cleanupPending: boolean;
};
export type DocumentView = Pick<DocumentRecord, "id" | "filename" | "sizeBytes" | "createdAt" | "status" | "cleanupPending">
  & { documentType: string | null; parseStatus: ParseStatus | null; parseProgress: number; parseTotal: number; parseError: ParseErrorCode | null };

export interface DocumentRepository {
  create(record: SavedFile & { filename: string; ownerId: string }): Promise<{ document: DocumentRecord; duplicate: boolean }>;
  list(): Promise<DocumentRecord[]>;
  find(id: string): Promise<DocumentRecord | null>;
  setDocumentType(id: string, documentType: string): Promise<DocumentRecord | null>;
  markDeleted(id: string): Promise<DocumentRecord | null>;
  finishCleanup(id: string): Promise<void>;
}

// list() 会附带解析任务状态、进度与失败原因；其余读写路径不带这些列，缺省即「尚未解析、进度 0、无原因」。
export function documentView(record: DocumentRecord & { documentType?: string | null; parseStatus?: ParseStatus | null; parseProgress?: number | null; parseTotal?: number | null; parseError?: ParseErrorCode | null }): DocumentView {
  const { id, filename, sizeBytes, createdAt, status, cleanupPending } = record;
  return { id, filename, sizeBytes, createdAt, status, cleanupPending: Boolean(cleanupPending), documentType: record.documentType ?? null,
    parseStatus: record.parseStatus ?? null, parseProgress: record.parseProgress ?? 0, parseTotal: record.parseTotal ?? 0,
    parseError: record.parseError ?? null };
}
