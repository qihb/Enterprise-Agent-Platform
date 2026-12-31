import { randomUUID } from "node:crypto";
import type { SqlConnection, SqlPool } from "../../db/repository";
import { DocumentError } from "../documents/errors";
import type {
  BusinessGrantRecord,
  BusinessOperationRecord,
  BusinessServiceRecord,
  GrantSubjectType,
  ServiceStatus,
  ServiceTransport,
  UsableOperation,
} from "./types";

// 业务服务登记 / 契约 / 授权与业务取数审计的持久化。
// 与 PgAuth 同构的 tx / read 事务模式；异常统一收敛为 DocumentError。
export type BusinessAuditEvent =
  | "business.queried"
  | "business.service_registered"
  | "business.service_updated"
  | "business.service_disabled";

// 契约写入形态：id 由仓储生成，read_only 恒为真（本阶段只允许只读）。
export type OperationWrite = {
  operationName: string;
  description: string;
  allowedParameters: string[];
  requiredParameters: string[];
  displayFields: string[];
  externalAllowed: boolean;
  timeoutMs: number;
};

export type GrantSubject = { subjectType: GrantSubjectType; subjectId: string };

// 加密后的访问凭证：密文为 AES-256-GCM 结果；提示只含方案与末 4 位，不含明文。
export type StoredCredential = { cipher: Buffer; hint: string };

export interface BusinessRepository {
  listServices(): Promise<BusinessServiceRecord[]>;
  findService(id: string): Promise<BusinessServiceRecord | null>;
  createService(input: {
    name: string;
    endpoint: string;
    registeredBy: string;
    operations: OperationWrite[];
    credential: StoredCredential | null;
  }): Promise<BusinessServiceRecord>;
  updateService(input: {
    id: string;
    name: string;
    endpoint: string;
    status: ServiceStatus;
    operations: OperationWrite[];
    // 缺省（undefined）保持现有凭证不变；null 清除；给值则覆盖为新凭证。
    credential?: StoredCredential | null;
  }): Promise<BusinessServiceRecord>;
  // 取数时按服务编号取回加密凭证密文；无凭证的服务返回 null。绝不返回明文。
  findCredential(serviceId: string): Promise<Buffer | null>;
  setGrant(input: { serviceId: string; subject: GrantSubject; canUse: boolean; grantedBy: string }): Promise<void>;
  listGrants(serviceId: string): Promise<BusinessGrantRecord[]>;
  listAllGrants(): Promise<BusinessGrantRecord[]>;
  usableOperations(actor: { userKey: string; departmentIds: readonly string[] }): Promise<UsableOperation[]>;
  usableServiceIds(actor: { userKey: string; departmentIds: readonly string[] }): Promise<string[]>;
  recordAudit(eventType: BusinessAuditEvent, actorId: string, metrics: Record<string, unknown> | null): Promise<void>;
}

const serviceFields = `id, name, endpoint, transport, status, registered_by AS "registeredBy",
  created_at::text AS "createdAt", updated_at::text AS "updatedAt",
  credential_hint AS "credentialHint"`;

const operationFields = `id, service_id AS "serviceId", operation_name AS "operationName", description,
  allowed_parameters AS "allowedParameters", required_parameters AS "requiredParameters",
  display_fields AS "displayFields", external_allowed AS "externalAllowed", timeout_ms AS "timeoutMs"`;

const grantFields = `service_id AS "serviceId", subject_type AS "subjectType", subject_id AS "subjectId",
  can_use AS "canUse", granted_by AS "grantedBy", revoked_at::text AS "revokedAt", updated_at::text AS "updatedAt"`;

type ServiceRow = Omit<BusinessServiceRecord, "operations">;
type OperationRow = Omit<BusinessOperationRecord, "readOnly">;

function withReadOnly(row: OperationRow): BusinessOperationRecord {
  return { ...row, readOnly: true };
}

export class PgBusiness implements BusinessRepository {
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

  private async operationsOf(client: SqlConnection, serviceIds: readonly string[]): Promise<OperationRow[]> {
    if (!serviceIds.length) return [];
    const { rows } = await client.query<OperationRow>(`SELECT ${operationFields}
      FROM eap.business_mcp_operations WHERE service_id = ANY($1::uuid[])
      ORDER BY service_id, operation_name`, [serviceIds]);
    return rows;
  }

  private async assemble(client: SqlConnection, services: ServiceRow[]): Promise<BusinessServiceRecord[]> {
    const operations = await this.operationsOf(client, services.map((service) => service.id));
    return services.map((service) => ({
      ...service,
      operations: operations.filter((row) => row.serviceId === service.id).map(withReadOnly),
    }));
  }

  async listServices(): Promise<BusinessServiceRecord[]> {
    return this.read(async (client) => {
      const { rows } = await client.query<ServiceRow>(`SELECT ${serviceFields}
        FROM eap.business_mcp_services ORDER BY created_at DESC, id DESC`);
      return this.assemble(client, rows);
    });
  }

  async findService(id: string): Promise<BusinessServiceRecord | null> {
    return this.read(async (client) => {
      const { rows } = await client.query<ServiceRow>(
        `SELECT ${serviceFields} FROM eap.business_mcp_services WHERE id = $1`, [id]);
      if (!rows[0]) return null;
      const [service] = await this.assemble(client, rows);
      return service ?? null;
    });
  }

  private async writeOperations(client: SqlConnection, serviceId: string, operations: readonly OperationWrite[]) {
    await client.query("DELETE FROM eap.business_mcp_operations WHERE service_id = $1", [serviceId]);
    for (const operation of operations) {
      await client.query(`INSERT INTO eap.business_mcp_operations
        (id, service_id, operation_name, description, allowed_parameters, required_parameters,
         display_fields, external_allowed, timeout_ms, read_only)
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,true)`, [
        randomUUID(), serviceId, operation.operationName, operation.description,
        operation.allowedParameters, operation.requiredParameters, operation.displayFields,
        operation.externalAllowed, operation.timeoutMs,
      ]);
    }
  }

  // 取数时取回加密凭证：只回密文，绝不回明文。
  async findCredential(serviceId: string): Promise<Buffer | null> {
    return this.read(async (client) => {
      const { rows } = await client.query<{ credentialCipher: Buffer | null }>(
        `SELECT credential_cipher AS "credentialCipher"
          FROM eap.business_mcp_services WHERE id = $1`, [serviceId]);
      return rows[0]?.credentialCipher ?? null;
    });
  }

  // 登记：落库即默认停用（status 由迁移默认值 'disabled' 决定），必须显式启用才对外生效。
  async createService(input: {
    name: string;
    endpoint: string;
    registeredBy: string;
    operations: OperationWrite[];
    credential: StoredCredential | null;
  }): Promise<BusinessServiceRecord> {
    const id = randomUUID();
    return this.tx(async (client) => {
      await client.query(`INSERT INTO eap.business_mcp_services
        (id, name, endpoint, transport, registered_by, credential_cipher, credential_hint)
        VALUES ($1,$2,$3,'streamable_http',$4,$5,$6)`, [
        id, input.name, input.endpoint, input.registeredBy,
        input.credential?.cipher ?? null, input.credential?.hint ?? null,
      ]);
      await this.writeOperations(client, id, input.operations);
      const { rows } = await client.query<ServiceRow>(
        `SELECT ${serviceFields} FROM eap.business_mcp_services WHERE id = $1`, [id]);
      const [service] = await this.assemble(client, rows);
      if (!service) throw new DocumentError("database_failed");
      return service;
    });
  }

  async updateService(input: {
    id: string;
    name: string;
    endpoint: string;
    status: ServiceStatus;
    operations: OperationWrite[];
    credential?: StoredCredential | null;
  }): Promise<BusinessServiceRecord> {
    return this.tx(async (client) => {
      // 凭证缺省时不触碰该列（保持现状）；null 清空；给值则覆盖。
      const params: unknown[] = [input.id, input.name, input.endpoint, input.status];
      let sql = `UPDATE eap.business_mcp_services
        SET name = $2, endpoint = $3, status = $4, updated_at = now()`;
      if (input.credential !== undefined) {
        params.push(input.credential?.cipher ?? null, input.credential?.hint ?? null);
        sql += `, credential_cipher = $${params.length - 1}, credential_hint = $${params.length}`;
      }
      const touched = await client.query<{ id: string }>(`${sql} WHERE id = $1 RETURNING id`, params);
      if (!touched.rows.length) throw new DocumentError("not_found");
      await this.writeOperations(client, input.id, input.operations);
      const { rows } = await client.query<ServiceRow>(
        `SELECT ${serviceFields} FROM eap.business_mcp_services WHERE id = $1`, [input.id]);
      const [service] = await this.assemble(client, rows);
      if (!service) throw new DocumentError("database_failed");
      return service;
    });
  }

  // 授权：服务 + 主体唯一；重复配置就地更新，撤销时写 revoked_at。
  async setGrant(input: { serviceId: string; subject: GrantSubject; canUse: boolean; grantedBy: string }): Promise<void> {
    await this.tx(async (client) => {
      const exists = await client.query<{ id: string }>(
        "SELECT id FROM eap.business_mcp_services WHERE id = $1", [input.serviceId]);
      if (!exists.rows.length) throw new DocumentError("not_found");
      await client.query(`INSERT INTO eap.business_mcp_grants
        (service_id, subject_type, subject_id, can_use, granted_by, revoked_at, updated_at)
        VALUES ($1,$2,$3,$4,$5,$6,now())
        ON CONFLICT (service_id, subject_type, subject_id) DO UPDATE
          SET can_use = EXCLUDED.can_use,
              granted_by = EXCLUDED.granted_by,
              revoked_at = EXCLUDED.revoked_at,
              updated_at = now()`, [
        input.serviceId, input.subject.subjectType, input.subject.subjectId, input.canUse,
        input.grantedBy, input.canUse ? null : new Date().toISOString(),
      ]);
    });
  }

  async listGrants(serviceId: string): Promise<BusinessGrantRecord[]> {
    return this.read(async (client) => {
      const { rows } = await client.query<BusinessGrantRecord>(
        `SELECT ${grantFields} FROM eap.business_mcp_grants WHERE service_id = $1
        ORDER BY subject_type, subject_id`, [serviceId]);
      return rows;
    });
  }

  // 管理页一次取回全部授权，避免按服务逐个往返。
  async listAllGrants(): Promise<BusinessGrantRecord[]> {
    return this.read(async (client) => {
      const { rows } = await client.query<BusinessGrantRecord>(
        `SELECT ${grantFields} FROM eap.business_mcp_grants ORDER BY service_id, subject_type, subject_id`);
      return rows;
    });
  }

  // 可用操作：服务已启用，且授予到「本人」或「本人所在部门（含上级部门）」且未撤销。
  // 部门主体按部门链匹配：授予上级部门即覆盖其全部下属，符合「按部门开放」的直觉。
  async usableOperations(actor: { userKey: string; departmentIds: readonly string[] }): Promise<UsableOperation[]> {
    return this.read(async (client) => {
      const { rows } = await client.query<UsableOperation & { timeoutMs: number }>(`SELECT
        s.id AS "serviceId", s.name AS "serviceName", s.endpoint AS "endpoint",
        o.operation_name AS "operationName", o.description AS "description",
        o.allowed_parameters AS "allowedParameters", o.required_parameters AS "requiredParameters",
        o.display_fields AS "displayFields", o.external_allowed AS "externalAllowed", o.timeout_ms AS "timeoutMs"
      FROM eap.business_mcp_services s
      JOIN eap.business_mcp_operations o ON o.service_id = s.id
      WHERE s.status = 'enabled' AND EXISTS (
        SELECT 1 FROM eap.business_mcp_grants g
        WHERE g.service_id = s.id AND g.can_use = true AND g.revoked_at IS NULL
          AND ((g.subject_type = 'user' AND g.subject_id = $1)
            OR (g.subject_type = 'department' AND g.subject_id = ANY($2::text[])))
      )
      ORDER BY s.created_at DESC, s.id, o.operation_name`, [actor.userKey, actor.departmentIds]);
      return rows.map((row) => ({ ...row, timeoutMs: Number(row.timeoutMs) }));
    });
  }

  // 当前员工可用的服务编号集合：用于停用 / 撤权后历史证据不再外发。
  async usableServiceIds(actor: { userKey: string; departmentIds: readonly string[] }): Promise<string[]> {
    return this.read(async (client) => {
      const { rows } = await client.query<{ id: string }>(`SELECT DISTINCT s.id
      FROM eap.business_mcp_services s
      WHERE s.status = 'enabled' AND EXISTS (
        SELECT 1 FROM eap.business_mcp_grants g
        WHERE g.service_id = s.id AND g.can_use = true AND g.revoked_at IS NULL
          AND ((g.subject_type = 'user' AND g.subject_id = $1)
            OR (g.subject_type = 'department' AND g.subject_id = ANY($2::text[])))
      )`, [actor.userKey, actor.departmentIds]);
      return rows.map((row) => row.id);
    });
  }

  // 业务审计：只记服务标识 / 操作名 / 结果码 / 耗时等指标，不落业务正文、问题或答案。
  async recordAudit(eventType: BusinessAuditEvent, actorId: string, metrics: Record<string, unknown> | null): Promise<void> {
    await this.tx(async (client) => {
      await client.query(`INSERT INTO eap.audit_events (id, event_type, actor_id, document_id, metrics)
        VALUES ($1,$2,$3,NULL,$4)`, [
        randomUUID(), eventType, actorId, metrics ? JSON.stringify(metrics) : null,
      ]);
    });
  }
}

// 供服务层复用：远端只读传输方式目前仅有 streamable_http。
export const DEFAULT_TRANSPORT: ServiceTransport = "streamable_http";
