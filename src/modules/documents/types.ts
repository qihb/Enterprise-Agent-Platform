import type { SavedFile } from "../../adapters/storage/local";
import type { DocumentAccessScope } from "../../db/authz";
import type { ParseErrorCode, ParseStatus, SourceType } from "../parsing/types";

export type DocumentStatus = "stored" | "deleted";
export type DocumentShareScope = "private" | "department";
export type DocumentClassification = "internal" | "confidential" | "restricted";
export type DocumentListScope = "all" | "mine" | "department";

export type DocumentRecord = SavedFile & {
  filename: string;
  ownerId: string;
  createdAt: string;
  updatedAt: string;
  deletedAt: string | null;
  status: DocumentStatus;
  cleanupPending: boolean;
  shareScope?: DocumentShareScope;
  departmentId?: string | null;
  publishedBy?: string | null;
  publishedAt?: string | null;
  classification?: DocumentClassification;
  externalAllowed?: boolean;
  documentType?: string | null;
};

export type DocumentView = Pick<DocumentRecord, "id" | "filename" | "sizeBytes" | "createdAt" | "status" | "cleanupPending"> & {
  sourceType: SourceType;
  shareScope?: DocumentShareScope;
  departmentId?: string | null;
  publishedAt?: string | null;
  classification?: DocumentClassification;
  externalAllowed?: boolean;
  canManage?: boolean;
  documentType: string | null;
  parseStatus: ParseStatus | null;
  parseProgress: number;
  parseTotal: number;
  parseError: ParseErrorCode | null;
};

export type PublishDocumentInput = {
  departmentId: string;
  classification?: DocumentClassification;
  externalAllowed?: boolean;
};

export interface DocumentRepository {
  create(record: SavedFile & { filename: string; ownerId: string }, actor?: DocumentAccessScope): Promise<{ document: DocumentRecord; duplicate: boolean }>;
  list(actor?: DocumentAccessScope, scope?: DocumentListScope): Promise<DocumentRecord[]>;
  find(id: string, actor?: DocumentAccessScope): Promise<DocumentRecord | null>;
  setDocumentType(id: string, documentType: string, actor?: DocumentAccessScope): Promise<DocumentRecord | null>;
  publish?(id: string, input: PublishDocumentInput, actor: DocumentAccessScope): Promise<DocumentRecord | null>;
  revoke?(id: string, actor: DocumentAccessScope): Promise<DocumentRecord | null>;
  setExternalAllowed?(id: string, externalAllowed: boolean, actor: DocumentAccessScope): Promise<DocumentRecord | null>;
  markDeleted(id: string, actor?: DocumentAccessScope): Promise<DocumentRecord | null>;
  finishCleanup(id: string, actor?: DocumentAccessScope): Promise<void>;
}

// list() 会附带解析任务状态、进度与失败原因；其余读写路径不带这些列，缺省即「尚未解析、进度 0、无原因」。
export function documentView(
  record: DocumentRecord & {
    documentType?: string | null;
    parseStatus?: ParseStatus | null;
    parseProgress?: number | null;
    parseTotal?: number | null;
    parseError?: ParseErrorCode | null;
    canManage?: boolean;
  },
  actor?: DocumentAccessScope,
): DocumentView {
  const { id, filename, sizeBytes, createdAt, status, cleanupPending, ownerId } = record;
  const shareScope: DocumentShareScope = record.shareScope ?? "private";
  const departmentId = record.departmentId ?? null;
  const canManage = record.canManage ?? (actor
    ? ownerId === actor.userKey || (shareScope === "department" && Boolean(departmentId) && actor.managedDepartmentIds.includes(departmentId!))
    : true);
  return {
    id,
    filename,
    sizeBytes,
    createdAt,
    status,
    cleanupPending: Boolean(cleanupPending),
    sourceType: record.sourceType,
    shareScope,
    departmentId,
    publishedAt: record.publishedAt ?? null,
    classification: record.classification ?? "internal",
    externalAllowed: Boolean(record.externalAllowed),
    canManage,
    documentType: record.documentType ?? null,
    parseStatus: record.parseStatus ?? null,
    parseProgress: record.parseProgress ?? 0,
    parseTotal: record.parseTotal ?? 0,
    parseError: record.parseError ?? null,
  };
}
