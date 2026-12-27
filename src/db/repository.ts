import { randomUUID } from "node:crypto";
import { DocumentError } from "../modules/documents/errors";
import type {
  DocumentListScope,
  DocumentRecord,
  DocumentRepository,
  PublishDocumentInput,
} from "../modules/documents/types";
import type { SavedFile } from "../adapters/storage/local";
import {
  canManageRecord,
  documentManageableSql,
  documentReadableSql,
  LEGACY_LOCAL_ACTOR,
  type DocumentAccessScope,
} from "./authz";

export interface SqlConnection {
  query<T = Record<string, unknown>>(sql: string, values?: unknown[]): Promise<{ rows: T[] }>;
  release(destroy?: boolean): void;
}
export interface SqlPool {
  connect(): Promise<SqlConnection>;
}

const fields = `d.id, d.filename, d.size_bytes AS "sizeBytes", d.storage_key AS "storageKey",
  d.content_hash AS "contentHash", d.owner_id AS "ownerId", d.status, d.source_type AS "sourceType",
  d.document_type AS "documentType",
  d.share_scope AS "shareScope", d.department_id AS "departmentId",
  d.published_by AS "publishedBy", d.published_at::text AS "publishedAt",
  d.classification, d.external_allowed AS "externalAllowed",
  d.created_at::text AS "createdAt", d.updated_at::text AS "updatedAt",
  d.deleted_at::text AS "deletedAt", d.cleanup_pending AS "cleanupPending"`;

const readable = documentReadableSql("d", 1, 2, 3);
const manageable = documentManageableSql("d", 1, 2);

export class PgDocuments implements DocumentRepository {
  constructor(private readonly pool: SqlPool) {}

  private async transaction<T>(run: (client: SqlConnection) => Promise<T>): Promise<T> {
    let client: SqlConnection | undefined;
    let committing = false;
    let destroy = false;
    try {
      client = await this.pool.connect();
      await client.query("BEGIN");
      const result = await run(client);
      committing = true;
      await client.query("COMMIT");
      return result;
    } catch (error) {
      if (client) {
        try { await client.query("ROLLBACK"); } catch { destroy = true; }
      }
      if (committing) throw new DocumentError("save_uncertain");
      throw error instanceof DocumentError ? error : new DocumentError("database_failed");
    } finally {
      client?.release(destroy);
    }
  }

  async check() {
    let client: SqlConnection | undefined;
    try {
      client = await this.pool.connect();
      const { rows } = await client.query<{ unsafe: boolean }>(`SELECT
        (r.rolsuper OR r.rolcreatedb OR r.rolcreaterole
        OR has_table_privilege(current_user, 'eap.audit_events', 'UPDATE,DELETE,TRUNCATE'))
        AS unsafe FROM pg_roles r WHERE r.rolname = current_user`);
      if (!rows[0] || rows[0].unsafe) throw new DocumentError("not_configured");
    } catch (error) {
      throw error instanceof DocumentError ? error : new DocumentError("database_failed");
    } finally {
      client?.release();
    }
  }

  async create(record: SavedFile & { filename: string; ownerId: string }, actor: DocumentAccessScope = LEGACY_LOCAL_ACTOR) {
    const owner = actor.userKey || record.ownerId;
    return this.transaction(async (client) => {
      const { rows } = await client.query<DocumentRecord>(`INSERT INTO eap.documents AS d
        (id, owner_id, filename, storage_key, size_bytes, content_hash, source_type)
        VALUES ($1,$2,$3,$4,$5,$6,$7)
        ON CONFLICT (owner_id, content_hash) WHERE status = 'stored' DO NOTHING
        RETURNING ${fields}`, [
        record.id, owner, record.filename, record.storageKey, record.sizeBytes, record.contentHash, record.sourceType,
      ]);
      if (!rows.length) {
        const existing = await client.query<DocumentRecord>(`SELECT ${fields} FROM eap.documents d
          WHERE d.owner_id = $1 AND EXISTS (
            SELECT 1 FROM eap.document_acl a WHERE a.document_id = d.id
            AND a.subject_type = 'user' AND a.subject_id = $1 AND a.can_read = true AND a.revoked_at IS NULL
          ) AND d.content_hash = $2 AND d.status = 'stored'`, [owner, record.contentHash]);
        if (!existing.rows[0]) throw new DocumentError("forbidden");
        return { document: existing.rows[0], duplicate: true };
      }
      await client.query(`INSERT INTO eap.document_acl (document_id, subject_type, subject_id, can_read)
        VALUES ($1,'user',$2,true)`, [record.id, owner]);
      await client.query(`INSERT INTO eap.audit_events (id, event_type, actor_id, document_id)
        VALUES ($1,'document.uploaded',$2,$3)`, [randomUUID(), owner, record.id]);
      return { document: rows[0], duplicate: false };
    });
  }

  async list(actor: DocumentAccessScope = LEGACY_LOCAL_ACTOR, scope: DocumentListScope = "all") {
    return this.transaction(async (client) => {
      const scopeSql = scope === "mine"
        ? "AND d.owner_id = $1"
        : scope === "department"
          ? "AND d.share_scope = 'department'"
          : "";
      // 左连接解析任务：无任务时 parseStatus 为 NULL、进度为 0，映射为「尚未解析」。
      const { rows } = await client.query<DocumentRecord & { parseStatus: string | null; parseProgress: number; parseTotal: number; parseError: string | null }>(`SELECT ${fields},
        j.status AS "parseStatus", j.progress_pages AS "parseProgress", j.total_pages AS "parseTotal",
        j.error_code AS "parseError"
        FROM eap.documents d
        LEFT JOIN eap.document_parse_jobs j ON j.document_id = d.id
        WHERE ${readable} ${scopeSql} AND (d.status = 'stored' OR (d.status = 'deleted' AND d.cleanup_pending))
        ORDER BY d.created_at DESC, d.id DESC LIMIT 200`, [
        actor.userKey, actor.departmentIds, actor.managedDepartmentIds,
      ]);
      return rows;
    });
  }

  async find(id: string, actor: DocumentAccessScope = LEGACY_LOCAL_ACTOR) {
    return this.transaction(async (client) => {
      const { rows } = await client.query<DocumentRecord>(`SELECT ${fields} FROM eap.documents d
        WHERE ${readable} AND d.id = $4 AND d.status = 'stored'`, [
        actor.userKey, actor.departmentIds, actor.managedDepartmentIds, id,
      ]);
      return rows[0] ?? null;
    });
  }

  // 人工修正资料类型：不可见返回 null（404），仅可读无管理权返回 403。
  async setDocumentType(id: string, documentType: string, actor: DocumentAccessScope = LEGACY_LOCAL_ACTOR) {
    return this.transaction(async (client) => {
      const current = await client.query<DocumentRecord>(`SELECT ${fields} FROM eap.documents d
        WHERE ${readable} AND d.id = $4 AND d.status = 'stored' FOR UPDATE OF d`, [
        actor.userKey, actor.departmentIds, actor.managedDepartmentIds, id,
      ]);
      if (!current.rows[0]) return null;
      if (!canManageRecord(actor, current.rows[0])) throw new DocumentError("permission_denied");
      const { rows } = await client.query<DocumentRecord>(`UPDATE eap.documents d
        SET document_type = $3, updated_at = GREATEST(now(), d.updated_at)
        WHERE ${manageable} AND d.id = $4 AND d.status = 'stored' RETURNING ${fields}`, [
        actor.userKey, actor.managedDepartmentIds, documentType, id,
      ]);
      return rows[0] ?? null;
    });
  }

  async publish(id: string, input: PublishDocumentInput, actor: DocumentAccessScope): Promise<DocumentRecord | null> {
    return this.transaction(async (client) => {
      const current = await client.query<DocumentRecord>(`SELECT ${fields} FROM eap.documents d
        WHERE ${readable} AND d.id = $4 AND d.status = 'stored' FOR UPDATE OF d`, [
        actor.userKey, actor.departmentIds, actor.managedDepartmentIds, id,
      ]);
      if (!current.rows[0]) return null;
      if (!canManageRecord(actor, current.rows[0])) throw new DocumentError("permission_denied");

      const classification = input.classification ?? current.rows[0].classification ?? "internal";
      const externalAllowed = classification === "restricted"
        ? false
        : (input.externalAllowed ?? Boolean(current.rows[0].externalAllowed));

      const { rows } = await client.query<DocumentRecord>(`UPDATE eap.documents d
        SET share_scope = 'department',
            department_id = $3,
            published_by = $1,
            published_at = now(),
            classification = $4,
            external_allowed = $5,
            updated_at = GREATEST(now(), d.updated_at)
        WHERE ${manageable} AND d.id = $6 AND d.status = 'stored' RETURNING ${fields}`, [
        actor.userKey, actor.managedDepartmentIds, input.departmentId, classification, externalAllowed, id,
      ]);
      if (!rows[0]) return null;

      await client.query(`UPDATE eap.document_acl
        SET can_read = false, revoked_at = now()
        WHERE document_id = $1 AND subject_type = 'department' AND subject_id <> $2 AND revoked_at IS NULL`, [
        id, input.departmentId,
      ]);
      await client.query(`INSERT INTO eap.document_acl (document_id, subject_type, subject_id, can_read, revoked_at)
        VALUES ($1,'department',$2,true,NULL)
        ON CONFLICT (document_id, subject_type, subject_id) DO UPDATE
          SET can_read = true, revoked_at = NULL`, [id, input.departmentId]);
      await client.query(`INSERT INTO eap.audit_events (id, event_type, actor_id, document_id, metrics)
        VALUES ($1,'document.published',$2,$3,$4)`, [
        randomUUID(), actor.userKey, id,
        JSON.stringify({ departmentId: input.departmentId, classification, externalAllowed }),
      ]);
      return rows[0];
    });
  }

  async revoke(id: string, actor: DocumentAccessScope): Promise<DocumentRecord | null> {
    return this.transaction(async (client) => {
      const current = await client.query<DocumentRecord>(`SELECT ${fields} FROM eap.documents d
        WHERE ${readable} AND d.id = $4 AND d.status = 'stored' FOR UPDATE OF d`, [
        actor.userKey, actor.departmentIds, actor.managedDepartmentIds, id,
      ]);
      if (!current.rows[0]) return null;
      if (!canManageRecord(actor, current.rows[0])) throw new DocumentError("permission_denied");

      const { rows } = await client.query<DocumentRecord>(`UPDATE eap.documents d
        SET share_scope = 'private',
            department_id = NULL,
            published_by = NULL,
            published_at = NULL,
            updated_at = GREATEST(now(), d.updated_at)
        WHERE ${manageable} AND d.id = $3 AND d.status = 'stored' RETURNING ${fields}`, [
        actor.userKey, actor.managedDepartmentIds, id,
      ]);
      if (!rows[0]) return null;

      await client.query(`UPDATE eap.document_acl
        SET can_read = false, revoked_at = now()
        WHERE document_id = $1 AND subject_type = 'department' AND revoked_at IS NULL`, [id]);
      await client.query(`INSERT INTO eap.audit_events (id, event_type, actor_id, document_id)
        VALUES ($1,'document.revoked',$2,$3)`, [randomUUID(), actor.userKey, id]);
      return rows[0];
    });
  }

  // 独立的「批准/禁止外发」开关：只切换 external_allowed，不改变共享范围，并写入审计。
  // 密级为「严格受限」的资料恒不可外发，直接拒绝。
  async setExternalAllowed(id: string, externalAllowed: boolean, actor: DocumentAccessScope): Promise<DocumentRecord | null> {
    return this.transaction(async (client) => {
      const current = await client.query<DocumentRecord>(`SELECT ${fields} FROM eap.documents d
        WHERE ${readable} AND d.id = $4 AND d.status = 'stored' FOR UPDATE OF d`, [
        actor.userKey, actor.departmentIds, actor.managedDepartmentIds, id,
      ]);
      if (!current.rows[0]) return null;
      if (!canManageRecord(actor, current.rows[0])) throw new DocumentError("permission_denied");
      if (externalAllowed && current.rows[0].classification === "restricted") {
        throw new DocumentError("restricted_document");
      }

      const { rows } = await client.query<DocumentRecord>(`UPDATE eap.documents d
        SET external_allowed = $3,
            updated_at = GREATEST(now(), d.updated_at)
        WHERE ${manageable} AND d.id = $4 AND d.status = 'stored' RETURNING ${fields}`, [
        actor.userKey, actor.managedDepartmentIds, externalAllowed, id,
      ]);
      if (!rows[0]) return null;

      await client.query(`INSERT INTO eap.audit_events (id, event_type, actor_id, document_id, metrics)
        VALUES ($1,'document.external_updated',$2,$3,$4)`, [
        randomUUID(), actor.userKey, id, JSON.stringify({ externalAllowed }),
      ]);
      return rows[0];
    });
  }

  async markDeleted(id: string, actor: DocumentAccessScope = LEGACY_LOCAL_ACTOR) {
    return this.transaction(async (client) => {
      const current = await client.query<DocumentRecord>(`SELECT ${fields} FROM eap.documents d
        WHERE ${readable} AND d.id = $4 FOR UPDATE OF d`, [
        actor.userKey, actor.departmentIds, actor.managedDepartmentIds, id,
      ]);
      if (!current.rows[0]) return null;
      if (!canManageRecord(actor, current.rows[0])) throw new DocumentError("permission_denied");

      await client.query(`UPDATE eap.document_parse_jobs SET status='cancelled',
        execution_token=NULL,lease_until=NULL,page_count=0,progress_pages=0,total_pages=0,error_code=NULL,
        completed_at=now(),updated_at=now() WHERE document_id=$1 AND status<>'cancelled'`, [id]);
      await client.query("DELETE FROM eap.document_blocks WHERE document_id=$1", [id]);
      await client.query("DELETE FROM eap.document_chunks WHERE document_id=$1", [id]);
      // Serialize first deletion; retries retain the original timestamp and audit event.
      if (current.rows[0].status === "deleted") return current.rows[0];
      const { rows } = await client.query<DocumentRecord>(`UPDATE eap.documents d
        SET status = 'deleted', cleanup_pending = true,
          deleted_at = GREATEST(now(), d.updated_at), updated_at = GREATEST(now(), d.updated_at)
        WHERE ${manageable} AND d.id = $3 AND d.status = 'stored' RETURNING ${fields}`, [
        actor.userKey, actor.managedDepartmentIds, id,
      ]);
      if (!rows.length) return null;
      await client.query(`INSERT INTO eap.audit_events (id, event_type, actor_id, document_id)
        VALUES ($1,'document.deleted',$2,$3)`, [randomUUID(), actor.userKey, id]);
      return rows[0];
    });
  }

  async finishCleanup(id: string, actor: DocumentAccessScope = LEGACY_LOCAL_ACTOR) {
    await this.transaction(async (client) => {
      await client.query(`UPDATE eap.documents d SET cleanup_pending = false,
          updated_at = GREATEST(now(), d.updated_at)
        WHERE ${manageable} AND d.id = $3 AND d.status = 'deleted' AND d.cleanup_pending`, [
        actor.userKey, actor.managedDepartmentIds, id,
      ]);
    });
  }
}
