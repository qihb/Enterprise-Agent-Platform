import type { SavedFile } from "../../adapters/storage/local";
import type { ParseStatus } from "../parsing/types";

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
  & { parseStatus: ParseStatus | null; parseProgress: number; parseTotal: number };

export interface DocumentRepository {
  create(record: SavedFile & { filename: string; ownerId: string }): Promise<{ document: DocumentRecord; duplicate: boolean }>;
  list(): Promise<DocumentRecord[]>;
  find(id: string): Promise<DocumentRecord | null>;
  markDeleted(id: string): Promise<DocumentRecord | null>;
  finishCleanup(id: string): Promise<void>;
}

// list() 会附带解析任务状态与进度；其余读写路径不带这些列，缺省即「尚未解析、进度 0」。
export function documentView(record: DocumentRecord & { parseStatus?: ParseStatus | null; parseProgress?: number | null; parseTotal?: number | null }): DocumentView {
  const { id, filename, sizeBytes, createdAt, status, cleanupPending } = record;
  return { id, filename, sizeBytes, createdAt, status, cleanupPending: Boolean(cleanupPending),
    parseStatus: record.parseStatus ?? null, parseProgress: record.parseProgress ?? 0, parseTotal: record.parseTotal ?? 0 };
}
