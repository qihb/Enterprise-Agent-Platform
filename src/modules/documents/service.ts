import type { FileStorage } from "../../adapters/storage/local";
import { LEGACY_LOCAL_ACTOR, type DocumentAccessScope } from "../../db/authz";
import type { ActorContext } from "../auth/types";
import type { SourceType } from "../parsing/types";
import { DocumentError, UUID } from "./errors";
import { isDocumentType } from "./taxonomy";
import {
  documentView,
  type DocumentClassification,
  type DocumentListScope,
  type DocumentRepository,
  type PublishDocumentInput,
} from "./types";

const CLASSIFICATIONS = new Set<DocumentClassification>(["internal", "confidential", "restricted"]);

export class DocumentService {
  private readonly access: DocumentAccessScope;

  constructor(
    private readonly repository: DocumentRepository,
    private readonly storage: FileStorage,
    private readonly actor?: ActorContext,
  ) {
    this.access = actor
      ? {
          userKey: actor.userKey,
          departmentIds: actor.departmentIds,
          managedDepartmentIds: actor.managedDepartmentIds,
        }
      : LEGACY_LOCAL_ACTOR;
  }

  async list(scope: DocumentListScope = "all") {
    return (await this.repository.list(this.access, scope)).map((record) => documentView(record, this.access));
  }

  // 人工修正资料类型：越权/已删按不存在处理，仅可读无管理权返回 403，取值必须在受控词表内。
  async setType(id: string, type: unknown) {
    if (!UUID.test(id)) throw new DocumentError("not_found");
    if (!isDocumentType(type)) throw new DocumentError("invalid_type");
    const record = await this.repository.setDocumentType(id, type, this.access);
    if (!record) throw new DocumentError("not_found");
    return { document: documentView(record, this.access) };
  }

  async upload(filename: string, sourceType: SourceType, body: ReadableStream<Uint8Array> | null) {
    if (this.actor && !this.actor.canUpload) {
      throw new DocumentError("upload_forbidden");
    }
    const saved = await this.storage.save(body, sourceType);
    let result;
    try {
      result = await this.repository.create({ ...saved, filename, ownerId: this.access.userKey }, this.access);
    } catch (error) {
      // An interrupted COMMIT may have succeeded. Preserve its file until the database can be reconciled.
      if (!(error instanceof DocumentError && error.code === "save_uncertain")) {
        await this.storage.remove(saved.storageKey).catch(() => {});
      }
      throw error;
    }
    let duplicateCleanupPending = false;
    if (result.duplicate) {
      try { await this.storage.remove(saved.storageKey); }
      catch { duplicateCleanupPending = true; }
    }
    return { document: documentView(result.document, this.access), duplicate: result.duplicate, duplicateCleanupPending };
  }

  async publish(id: string, input: Partial<PublishDocumentInput>) {
    if (!UUID.test(id)) throw new DocumentError("not_found");
    if (!this.repository.publish) throw new DocumentError("not_configured");
    const targetDepartmentId = (input.departmentId?.trim() || this.actor?.primaryDepartmentId || "").trim();
    if (!targetDepartmentId) throw new DocumentError("invalid_request");
    if (this.actor) {
      const allowedDepartments = new Set<string>([
        ...this.actor.managedDepartmentIds,
        ...(this.actor.primaryDepartmentId ? [this.actor.primaryDepartmentId] : []),
      ]);
      if (!allowedDepartments.has(targetDepartmentId)) throw new DocumentError("permission_denied");
    }
    if (input.classification !== undefined && !CLASSIFICATIONS.has(input.classification)) {
      throw new DocumentError("invalid_request");
    }
    const record = await this.repository.publish(id, {
      departmentId: targetDepartmentId,
      classification: input.classification,
      externalAllowed: typeof input.externalAllowed === "boolean" ? input.externalAllowed : undefined,
    }, this.access);
    if (!record) throw new DocumentError("not_found");
    return { document: documentView(record, this.access) };
  }

  async revoke(id: string) {
    if (!UUID.test(id)) throw new DocumentError("not_found");
    if (!this.repository.revoke) throw new DocumentError("not_configured");
    const record = await this.repository.revoke(id, this.access);
    if (!record) throw new DocumentError("not_found");
    return { document: documentView(record, this.access) };
  }

  // 独立的「批准/禁止外发」开关：只切换 external_allowed，不改变共享范围。
  async setExternalAllowed(id: string, externalAllowed: unknown) {
    if (!UUID.test(id)) throw new DocumentError("not_found");
    if (typeof externalAllowed !== "boolean") throw new DocumentError("invalid_request");
    if (!this.repository.setExternalAllowed) throw new DocumentError("not_configured");
    const record = await this.repository.setExternalAllowed(id, externalAllowed, this.access);
    if (!record) throw new DocumentError("not_found");
    return { document: documentView(record, this.access) };
  }

  async file(id: string) {
    if (!UUID.test(id)) throw new DocumentError("not_found");
    const record = await this.repository.find(id, this.access);
    if (!record || record.status === "deleted") throw new DocumentError("not_found");
    let data: Buffer;
    try { data = await this.storage.read(record.storageKey); }
    catch (error) {
      if (error instanceof DocumentError && error.code === "not_found") throw new DocumentError("storage_failed");
      throw error;
    }
    // Recheck after I/O so a concurrent deletion or revocation cannot expose the old file.
    if (!await this.repository.find(id, this.access)) throw new DocumentError("not_found");
    return { data, filename: record.filename };
  }

  async remove(id: string) {
    if (!UUID.test(id)) throw new DocumentError("not_found");
    const record = await this.repository.markDeleted(id, this.access);
    if (!record) throw new DocumentError("not_found");
    try {
      await this.storage.remove(record.storageKey);
      await this.repository.finishCleanup(id, this.access);
      return { cleanupPending: false };
    } catch {
      return { cleanupPending: true };
    }
  }
}
