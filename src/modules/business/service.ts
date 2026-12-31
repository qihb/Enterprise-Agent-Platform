import type { Tool, ToolArgs } from "../qa/tools";
import type { ActorContext } from "../auth/types";
import type { McpCaller } from "../../adapters/mcp/client";
import { DocumentError } from "../documents/errors";
import {
  allowedArguments,
  missingRequiredParameters,
  normalizeCredential,
  normalizeEndpoint,
  normalizeOperations,
  normalizeServiceName,
  trimFields,
} from "./contract";
import { CredentialCrypto, credentialHint } from "./credentials";
import { IDENTITY_HEADER, signIdentityCredential } from "./identity";
import type { BusinessRepository, GrantSubject, OperationWrite, StoredCredential } from "./repository";
import {
  NO_VISIBLE_RECORD_TEXT,
  type BusinessGrantRecord,
  type BusinessQueryResult,
  type BusinessServiceRecord,
  type BusinessServiceUpdateInput,
  type BusinessServiceInput,
  type ServiceStatus,
  type UsableOperation,
} from "./types";

// 业务服务：管理员侧的登记 / 启停 / 契约 / 授权，以及员工侧的可用操作与只读取数。
// 管理员侧仅平台管理员可操作；员工侧一律以当前员工身份取数，平台不代其过滤、不拿高权限账号取全量。

export type BusinessTooling = {
  tools: readonly Tool[];
  results: () => readonly BusinessQueryResult[];
};

// 合成数据标记：模拟 OA 走应用内只读路由，供画面提示「测试数据」。
function isSynthetic(operation: Pick<UsableOperation, "endpoint" | "serviceName">): boolean {
  return operation.endpoint.includes("/api/mock-oa") || operation.serviceName.includes("模拟");
}

function toWrites(operations: readonly BusinessServiceRecord["operations"][number][]): OperationWrite[] {
  return operations.map((operation) => ({
    operationName: operation.operationName,
    description: operation.description,
    allowedParameters: [...operation.allowedParameters],
    requiredParameters: [...operation.requiredParameters],
    displayFields: [...operation.displayFields],
    externalAllowed: operation.externalAllowed,
    timeoutMs: operation.timeoutMs,
  }));
}

export class BusinessService {
  // 访问凭证加解密器：凭证加密密钥缺省时为 null，此时不接受凭证（无凭证的服务不受影响）。
  private readonly credentials: CredentialCrypto | null;

  constructor(
    private readonly repo: BusinessRepository,
    private readonly caller: McpCaller,
    // 身份凭证签名密钥：缺省视为能力未配置，整体关闭（不登记、不可用、不取数）。
    private readonly identityKey: string,
    credentialKey = "",
  ) {
    this.credentials = credentialKey ? new CredentialCrypto(credentialKey) : null;
  }

  private get configured(): boolean {
    return this.identityKey.length > 0;
  }

  // 把归一化后的明文令牌加密为待落库凭证：密钥未配置即拒绝，绝不落明文。
  private storeCredential(value: { token: string } | null): StoredCredential | null {
    if (!value) return null;
    if (!this.credentials) throw new DocumentError("not_configured");
    return { cipher: this.credentials.encrypt(value.token), hint: credentialHint(value.token) };
  }

  // 取数前解密凭证并组装请求头：无凭证返回 {}；密钥未配置或解密失败返回 null（调用方收敛为错误）。
  private async credentialHeaders(serviceId: string): Promise<Record<string, string> | null> {
    let cipher: Buffer | null;
    try {
      cipher = await this.repo.findCredential(serviceId);
    } catch {
      return null;
    }
    if (!cipher) return {};
    if (!this.credentials) return null;
    try {
      return { authorization: `Bearer ${this.credentials.decrypt(cipher)}` };
    } catch {
      return null;
    }
  }

  private requireAdmin(actor: ActorContext) {
    if (!actor.isPlatformAdmin) throw new DocumentError("permission_denied");
  }

  async listServices(actor: ActorContext): Promise<BusinessServiceRecord[]> {
    this.requireAdmin(actor);
    return this.repo.listServices();
  }

  // 管理页一次取回全部服务授权，按服务编号在画面分组。
  async listGrants(actor: ActorContext): Promise<BusinessGrantRecord[]> {
    this.requireAdmin(actor);
    return this.repo.listAllGrants();
  }

  async registerService(actor: ActorContext, input: BusinessServiceInput): Promise<BusinessServiceRecord> {
    this.requireAdmin(actor);
    const name = normalizeServiceName(input?.name);
    const endpoint = normalizeEndpoint(input?.endpoint);
    const operations = normalizeOperations(input?.operations);
    const credential = this.storeCredential(
      input?.credential === undefined ? null : normalizeCredential(input.credential),
    );
    const service = await this.repo.createService({ name, endpoint, registeredBy: actor.userKey, operations, credential });
    await this.repo.recordAudit("business.service_registered", actor.userKey, {
      serviceId: service.id, operationCount: service.operations.length, status: service.status,
    });
    return service;
  }

  async updateService(actor: ActorContext, id: string, input: BusinessServiceUpdateInput): Promise<BusinessServiceRecord> {
    this.requireAdmin(actor);
    const current = await this.repo.findService(id);
    if (!current) throw new DocumentError("not_found");
    const name = input?.name === undefined ? current.name : normalizeServiceName(input.name);
    const endpoint = input?.endpoint === undefined ? current.endpoint : normalizeEndpoint(input.endpoint);
    const status: ServiceStatus = input?.status === undefined ? current.status : input.status;
    if (status !== "enabled" && status !== "disabled") throw new DocumentError("invalid_request");
    const operations = input?.operations === undefined
      ? toWrites(current.operations)
      : normalizeOperations(input.operations);
    // 凭证缺省表示保持不变；none 清除；bearer 更新为新令牌。
    const credential = input?.credential === undefined
      ? undefined
      : this.storeCredential(normalizeCredential(input.credential));
    const service = await this.repo.updateService({ id, name, endpoint, status, operations, credential });
    const disabling = status === "disabled" && current.status !== "disabled";
    await this.repo.recordAudit(
      disabling ? "business.service_disabled" : "business.service_updated",
      actor.userKey,
      { serviceId: id, status, operationCount: service.operations.length },
    );
    return service;
  }

  async setGrant(actor: ActorContext, serviceId: string, subject: GrantSubject, canUse: boolean): Promise<void> {
    this.requireAdmin(actor);
    if (subject.subjectType !== "user" && subject.subjectType !== "department") {
      throw new DocumentError("invalid_request");
    }
    const subjectId = subject.subjectId.trim();
    if (!subjectId || subjectId.length > 200 || /[\u0000-\u001f\u007f]/.test(subjectId)) {
      throw new DocumentError("invalid_request");
    }
    await this.repo.setGrant({ serviceId, subject: { subjectType: subject.subjectType, subjectId }, canUse, grantedBy: actor.userKey });
    await this.repo.recordAudit("business.service_updated", actor.userKey, {
      serviceId, subjectType: subject.subjectType, canUse,
    });
  }

  // 员工侧可用操作：能力未配置时整体为空，服务 / 契约不出现在模型上下文里。
  async usableOperations(actor: ActorContext): Promise<UsableOperation[]> {
    if (!this.configured) return [];
    return this.repo.usableOperations({ userKey: actor.userKey, departmentIds: actor.departmentIds });
  }

  // 当前员工可用的服务编号集合：供「停用 / 撤权后历史证据不再外发」使用。
  async usableServiceIds(actor: ActorContext): Promise<string[]> {
    if (!this.configured) return [];
    return this.repo.usableServiceIds({ userKey: actor.userKey, departmentIds: actor.departmentIds });
  }

  private async auditQuery(actor: ActorContext, operation: UsableOperation, resultCode: string, durationMs: number) {
    await this.repo.recordAudit("business.queried", actor.userKey, {
      serviceId: operation.serviceId, operation: operation.operationName, resultCode, durationMs,
    });
  }

  // 一次只读取数：校验参数 → 签发一次性员工身份凭证 → 调远端 → 按契约只保留可展示字段 → 记指标审计。
  async query(actor: ActorContext, operation: UsableOperation, args: Record<string, unknown>): Promise<BusinessQueryResult> {
    const base = {
      serviceId: operation.serviceId,
      serviceName: operation.serviceName,
      operationName: operation.operationName,
      description: operation.description,
      queriedAt: new Date().toISOString(),
      synthetic: isSynthetic(operation),
    };

    const missing = missingRequiredParameters(operation, args);
    if (missing.length) {
      await this.auditQuery(actor, operation, "need_clarify", 0);
      return { ...base, status: "need_clarify", fields: {}, externalized: false, missingParameters: missing };
    }

    // 解密并带上服务访问凭证（如 Bearer 令牌）；密钥未配置或解密失败即收敛为错误，不外发。
    const headers = await this.credentialHeaders(operation.serviceId);
    if (headers === null) {
      await this.auditQuery(actor, operation, "invalid_response", 0);
      return { ...base, status: "error", fields: {}, externalized: false };
    }

    const identity = signIdentityCredential(actor, this.identityKey);
    const started = Date.now();
    const outcome = await this.caller.call({
      endpoint: operation.endpoint,
      operation: operation.operationName,
      args: allowedArguments(operation, args),
      identity,
      identityHeader: IDENTITY_HEADER,
      headers,
      timeoutMs: operation.timeoutMs,
    });
    const durationMs = Date.now() - started;

    if (outcome.status === "error") {
      await this.auditQuery(actor, operation, outcome.code, durationMs);
      return { ...base, status: "error", fields: {}, externalized: false };
    }

    const data = outcome.data;
    const record = data && typeof data === "object" && !Array.isArray(data) ? data as Record<string, unknown> : null;
    const remoteStatus = record && typeof record.status === "string" ? record.status : undefined;
    // 源端未按员工鉴权返回「无权 / 不存在」时统一收敛，不外泄记录是否存在。
    if (remoteStatus === "denied" || remoteStatus === "not_found") {
      await this.auditQuery(actor, operation, "no_visible_record", durationMs);
      return { ...base, status: "not_found", fields: {}, externalized: false };
    }
    if (remoteStatus !== undefined && remoteStatus !== "ok") {
      await this.auditQuery(actor, operation, "invalid_response", durationMs);
      return { ...base, status: "error", fields: {}, externalized: false };
    }

    const rawFields = remoteStatus === "ok" ? record?.fields : data;
    const fields = trimFields(rawFields, operation.displayFields);
    await this.auditQuery(actor, operation, "ok", durationMs);
    return { ...base, status: "ok", fields, externalized: operation.externalAllowed };
  }
}

function toolDescription(operation: UsableOperation): string {
  const label = operation.description || operation.operationName;
  return `[${operation.serviceName}] ${label}（只读查询，需要时向业务系统实时取数）`;
}

function toolParameters(operation: UsableOperation): Record<string, unknown> {
  return {
    type: "object",
    properties: Object.fromEntries(
      operation.allowedParameters.map((name) => [name, { type: "string", description: `${name} 参数` }]),
    ),
    required: [...operation.requiredParameters],
    additionalProperties: false,
  };
}

// 工具返回给模型的文本：未标「允许外发」的操作只回一句提示，明细不进模型上下文。
function renderToolText(result: BusinessQueryResult): string {
  if (result.status === "need_clarify") {
    return `缺少必填参数：${(result.missingParameters ?? []).join("、")}。请先向用户追问，补齐后再查询。`;
  }
  if (result.status === "not_found") return NO_VISIBLE_RECORD_TEXT;
  if (result.status === "error") return `${result.serviceName} 暂时不可用，本次未取到数据。`;
  if (!result.externalized) {
    return `已生成 ${result.serviceName} 的结构化卡片；该操作未获准外发，明细不进入模型上下文。`;
  }
  return `${result.serviceName}（查询时间 ${result.queriedAt}）：${JSON.stringify(result.fields)}`;
}

// 把员工的可用操作组装为模型可见的只读工具；同时收集结构化结果供画面出卡片。
export function businessTooling(
  service: BusinessService,
  actor: ActorContext,
  operations: readonly UsableOperation[],
): BusinessTooling {
  const collected: BusinessQueryResult[] = [];
  const used = new Set<string>();
  const tools = operations.map((operation) => {
    let name = operation.operationName;
    let suffix = 2;
    while (used.has(name)) name = `${operation.operationName}_${suffix++}`;
    used.add(name);
    return {
      name,
      description: toolDescription(operation),
      parameters: toolParameters(operation),
      async run(args: ToolArgs) {
        const result = await service.query(actor, operation, args);
        collected.push(result);
        return renderToolText(result);
      },
    } satisfies Tool;
  });
  return { tools, results: () => collected };
}
