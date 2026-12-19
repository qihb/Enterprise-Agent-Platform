import { randomUUID } from "node:crypto";
import type { SqlConnection, SqlPool } from "../../db/repository";
import { DocumentError } from "../documents/errors";
import type {
  AuthSessionRecord,
  DirectoryUser,
  PlatformRoleName,
  PlatformRoleRow,
  UploadPermissionRow,
} from "./types";

export type AuthAuditEvent =
  | "auth.login"
  | "auth.logout"
  | "auth.session_revoked"
  | "permission.upload_updated"
  | "permission.role_updated"
  | "security.denied"
  | "security.external_blocked";

export interface AuthRepository {
  createSession(input: {
    sessionHash: string;
    user: DirectoryUser;
    expiresAt: Date;
  }): Promise<AuthSessionRecord>;
  findActiveSession(sessionHash: string): Promise<AuthSessionRecord | null>;
  refreshSessionOrg(sessionId: string, displayName: string, departmentIds: string[]): Promise<void>;
  revokeSession(sessionId: string): Promise<void>;
  revokeUserSessions(userKey: string): Promise<void>;
  listRolesForUser(userKey: string): Promise<PlatformRoleRow[]>;
  listAllRoles(): Promise<PlatformRoleRow[]>;
  upsertRole(input: {
    userKey: string;
    role: PlatformRoleName;
    scopeDepartmentId: string;
    canDelegateUpload: boolean;
    grantedBy: string;
  }): Promise<void>;
  deleteDeptAdminRole(userKey: string, scopeDepartmentId: string): Promise<void>;
  getUploadPermission(userKey: string): Promise<boolean>;
  listAllUploadPermissions(): Promise<UploadPermissionRow[]>;
  setUploadPermission(input: { userKey: string; canUpload: boolean; grantedBy: string }): Promise<void>;
  hasAnyPlatformRoles(): Promise<boolean>;
  recordAudit(eventType: AuthAuditEvent, actorId: string, documentId?: string | null, metrics?: Record<string, unknown> | null): Promise<void>;
}

const sessionFields = `id, session_hash AS "sessionHash", user_key AS "userKey", provider,
  tenant_id AS "tenantId", external_user_id AS "externalUserId", display_name AS "displayName",
  department_ids AS "departmentIds", org_verified_at::text AS "orgVerifiedAt",
  expires_at::text AS "expiresAt", revoked_at::text AS "revokedAt"`;

export class PgAuth implements AuthRepository {
  constructor(private readonly pool: SqlPool) {}

  private async tx<T>(run: (client: SqlConnection) => Promise<T>): Promise<T> {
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
      try { await client?.query("ROLLBACK"); } catch { destroy = true; }
      if (committing) throw new DocumentError("save_uncertain");
      throw error instanceof DocumentError ? error : new DocumentError("database_failed");
    } finally {
      client?.release(destroy);
    }
  }

  private async read<T>(run: (client: SqlConnection) => Promise<T>): Promise<T> {
    let client: SqlConnection | undefined;
    try {
      client = await this.pool.connect();
      return await run(client);
    } catch (error) {
      throw error instanceof DocumentError ? error : new DocumentError("database_failed");
    } finally {
      client?.release();
    }
  }

  async createSession(input: { sessionHash: string; user: DirectoryUser; expiresAt: Date }): Promise<AuthSessionRecord> {
    return this.tx(async (client) => {
      const { rows } = await client.query<AuthSessionRecord>(`INSERT INTO eap.auth_sessions
        (id, session_hash, user_key, provider, tenant_id, external_user_id, display_name, department_ids, org_verified_at, expires_at)
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8,now(),$9)
        RETURNING ${sessionFields}`, [
        randomUUID(), input.sessionHash, input.user.userKey, input.user.provider,
        input.user.tenantId, input.user.externalUserId, input.user.displayName,
        input.user.departmentIds, input.expiresAt.toISOString(),
      ]);
      return rows[0];
    });
  }

  async findActiveSession(sessionHash: string): Promise<AuthSessionRecord | null> {
    return this.read(async (client) => {
      const { rows } = await client.query<AuthSessionRecord>(`SELECT ${sessionFields}
        FROM eap.auth_sessions
        WHERE session_hash = $1 AND revoked_at IS NULL AND expires_at > now()`, [sessionHash]);
      return rows[0] ?? null;
    });
  }

  async refreshSessionOrg(sessionId: string, displayName: string, departmentIds: string[]): Promise<void> {
    await this.tx(async (client) => {
      await client.query(`UPDATE eap.auth_sessions
        SET display_name = $2, department_ids = $3, org_verified_at = now()
        WHERE id = $1 AND revoked_at IS NULL`, [sessionId, displayName, departmentIds]);
    });
  }

  async revokeSession(sessionId: string): Promise<void> {
    await this.tx(async (client) => {
      await client.query(`UPDATE eap.auth_sessions SET revoked_at = now()
        WHERE id = $1 AND revoked_at IS NULL`, [sessionId]);
    });
  }

  async revokeUserSessions(userKey: string): Promise<void> {
    await this.tx(async (client) => {
      await client.query(`UPDATE eap.auth_sessions SET revoked_at = now()
        WHERE user_key = $1 AND revoked_at IS NULL`, [userKey]);
    });
  }

  async listRolesForUser(userKey: string): Promise<PlatformRoleRow[]> {
    return this.read(async (client) => {
      const { rows } = await client.query<PlatformRoleRow>(`SELECT user_key AS "userKey", role,
        scope_department_id AS "scopeDepartmentId", can_delegate_upload AS "canDelegateUpload",
        granted_by AS "grantedBy", updated_at::text AS "updatedAt"
        FROM eap.user_platform_roles WHERE user_key = $1`, [userKey]);
      return rows;
    });
  }

  async listAllRoles(): Promise<PlatformRoleRow[]> {
    return this.read(async (client) => {
      const { rows } = await client.query<PlatformRoleRow>(`SELECT user_key AS "userKey", role,
        scope_department_id AS "scopeDepartmentId", can_delegate_upload AS "canDelegateUpload",
        granted_by AS "grantedBy", updated_at::text AS "updatedAt"
        FROM eap.user_platform_roles ORDER BY user_key, role, scope_department_id`);
      return rows;
    });
  }

  async upsertRole(input: {
    userKey: string;
    role: PlatformRoleName;
    scopeDepartmentId: string;
    canDelegateUpload: boolean;
    grantedBy: string;
  }): Promise<void> {
    await this.tx(async (client) => {
      await client.query(`INSERT INTO eap.user_platform_roles
        (user_key, role, scope_department_id, can_delegate_upload, granted_by, updated_at)
        VALUES ($1,$2,$3,$4,$5,now())
        ON CONFLICT (user_key, role, scope_department_id) DO UPDATE
          SET can_delegate_upload = EXCLUDED.can_delegate_upload,
              granted_by = EXCLUDED.granted_by,
              updated_at = now()`, [
        input.userKey, input.role, input.scopeDepartmentId, input.canDelegateUpload, input.grantedBy,
      ]);
    });
  }

  async deleteDeptAdminRole(userKey: string, scopeDepartmentId: string): Promise<void> {
    await this.tx(async (client) => {
      await client.query(`DELETE FROM eap.user_platform_roles
        WHERE user_key = $1 AND role = 'dept_admin' AND scope_department_id = $2`, [userKey, scopeDepartmentId]);
    });
  }

  async getUploadPermission(userKey: string): Promise<boolean> {
    return this.read(async (client) => {
      const { rows } = await client.query<{ canUpload: boolean }>(
        `SELECT can_upload AS "canUpload" FROM eap.upload_permissions WHERE user_key = $1`, [userKey]);
      return Boolean(rows[0]?.canUpload);
    });
  }

  async listAllUploadPermissions(): Promise<UploadPermissionRow[]> {
    return this.read(async (client) => {
      const { rows } = await client.query<UploadPermissionRow>(`SELECT user_key AS "userKey",
        can_upload AS "canUpload", granted_by AS "grantedBy", updated_at::text AS "updatedAt"
        FROM eap.upload_permissions ORDER BY user_key`);
      return rows;
    });
  }

  async setUploadPermission(input: { userKey: string; canUpload: boolean; grantedBy: string }): Promise<void> {
    await this.tx(async (client) => {
      await client.query(`INSERT INTO eap.upload_permissions (user_key, can_upload, granted_by, updated_at)
        VALUES ($1,$2,$3,now())
        ON CONFLICT (user_key) DO UPDATE
          SET can_upload = EXCLUDED.can_upload,
              granted_by = EXCLUDED.granted_by,
              updated_at = now()`, [input.userKey, input.canUpload, input.grantedBy]);
    });
  }

  async hasAnyPlatformRoles(): Promise<boolean> {
    return this.read(async (client) => {
      const { rows } = await client.query<{ present: boolean }>(
        `SELECT EXISTS (SELECT 1 FROM eap.user_platform_roles) AS present`);
      return Boolean(rows[0]?.present);
    });
  }

  async recordAudit(
    eventType: AuthAuditEvent,
    actorId: string,
    documentId: string | null = null,
    metrics: Record<string, unknown> | null = null,
  ): Promise<void> {
    await this.tx(async (client) => {
      await client.query(`INSERT INTO eap.audit_events (id, event_type, actor_id, document_id, metrics)
        VALUES ($1,$2,$3,$4,$5)`, [
        randomUUID(), eventType, actorId, documentId, metrics ? JSON.stringify(metrics) : null,
      ]);
    });
  }
}
