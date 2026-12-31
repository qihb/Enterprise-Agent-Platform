import { DocumentError } from "../documents/errors";
import { CREDENTIAL_MAX } from "./credentials";
import type { BusinessOperationInput, UsableOperation } from "./types";

// 契约校验与字段裁剪：全部为纯函数，便于单测；不引入任何 I/O。
// 口径——参数白名单只允许列内参数透传；required 必须是白名单子集；
// 只保留 display_fields 列出的可展示字段，其余一律丢弃。

// 远端操作名需满足 OpenAI function 命名规则（[a-zA-Z0-9_-]{1,64}），与迁移 CHECK 一致。
const OPERATION_NAME = /^[a-zA-Z0-9_-]{1,64}$/;
// 参数名与可展示字段名：允许点号以支持 source.field 这类扁平命名。
const FIELD_NAME = /^[a-zA-Z0-9_.-]{1,64}$/;

export const SERVICE_NAME_MAX = 120;
export const ENDPOINT_MAX = 500;
export const DESCRIPTION_MAX = 500;
export const OPERATIONS_MAX = 20;
export const FIELD_LIST_MAX = 40;
export const TIMEOUT_MIN = 500;
export const TIMEOUT_MAX = 30000;
export const TIMEOUT_DEFAULT = 5000;
// 单个可展示字段值的字符上限，避免远端返回超长正文随卡片 / 模型外发。
export const FIELD_VALUE_MAX = 500;

// 云环境元数据地址：即使部署在内网也一律拒绝，作为最基础的出网防呆。
const METADATA_HOSTS = new Set(["169.254.169.254", "metadata.google.internal", "metadata.azure.com"]);

export function normalizeServiceName(value: unknown): string {
  if (typeof value !== "string") throw new DocumentError("invalid_request");
  const name = value.trim();
  if (!name || name.length > SERVICE_NAME_MAX || /[\u0000-\u001f\u007f]/.test(name)) {
    throw new DocumentError("invalid_request");
  }
  return name;
}

// 远端地址：仅允许 http/https，不允许空白字符与元数据地址；私网地址由部署侧网络策略兜底。
export function normalizeEndpoint(value: unknown): string {
  if (typeof value !== "string") throw new DocumentError("invalid_request");
  const endpoint = value.trim();
  if (endpoint.length < 8 || endpoint.length > ENDPOINT_MAX || /\s/.test(endpoint)) {
    throw new DocumentError("invalid_request");
  }
  let url: URL;
  try {
    url = new URL(endpoint);
  } catch {
    throw new DocumentError("invalid_request");
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") throw new DocumentError("invalid_request");
  if (METADATA_HOSTS.has(url.hostname)) throw new DocumentError("invalid_request");
  return endpoint;
}

// 访问凭证归一化：none → null（无 / 清除）；bearer → 去除首尾空白后的令牌。
// 令牌不接受控制字符（含换行，防请求头注入），长度 1–2000。由调用方决定是否调用（缺省 ≠ none）。
export function normalizeCredential(value: unknown): { token: string } | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new DocumentError("invalid_request");
  const scheme = (value as { scheme?: unknown }).scheme;
  if (scheme === "none") return null;
  if (scheme !== "bearer") throw new DocumentError("invalid_request");
  const raw = (value as { token?: unknown }).token;
  if (typeof raw !== "string") throw new DocumentError("invalid_request");
  const token = raw.trim();
  if (!token || token.length > CREDENTIAL_MAX || /[\u0000-\u001f\u007f]/.test(token)) {
    throw new DocumentError("invalid_request");
  }
  return { token };
}

function normalizeFieldList(value: unknown): string[] {
  if (value === undefined) return [];
  if (!Array.isArray(value)) throw new DocumentError("invalid_request");
  const fields: string[] = [];
  for (const item of value) {
    if (typeof item !== "string") throw new DocumentError("invalid_request");
    const field = item.trim();
    if (!FIELD_NAME.test(field)) throw new DocumentError("invalid_request");
    if (!fields.includes(field)) fields.push(field);
  }
  if (fields.length > FIELD_LIST_MAX) throw new DocumentError("invalid_request");
  return fields;
}

function normalizeTimeout(value: unknown): number {
  if (value === undefined) return TIMEOUT_DEFAULT;
  if (typeof value !== "number" || !Number.isInteger(value) || value < TIMEOUT_MIN || value > TIMEOUT_MAX) {
    throw new DocumentError("invalid_request");
  }
  return value;
}

function normalizeDescription(value: unknown): string {
  if (value === undefined) return "";
  if (typeof value !== "string") throw new DocumentError("invalid_request");
  const description = value.trim();
  if (description.length > DESCRIPTION_MAX) throw new DocumentError("invalid_request");
  return description;
}

// 归一化单条契约：非法即拒绝，保证落库内容与迁移 CHECK 自洽。
export function normalizeOperation(input: BusinessOperationInput): {
  operationName: string;
  description: string;
  allowedParameters: string[];
  requiredParameters: string[];
  displayFields: string[];
  externalAllowed: boolean;
  timeoutMs: number;
} {
  if (!input || typeof input !== "object") throw new DocumentError("invalid_request");
  const operationName = typeof input.operationName === "string" ? input.operationName.trim() : "";
  if (!OPERATION_NAME.test(operationName)) throw new DocumentError("invalid_request");
  const allowedParameters = normalizeFieldList(input.allowedParameters);
  const requiredParameters = normalizeFieldList(input.requiredParameters);
  if (requiredParameters.some((name) => !allowedParameters.includes(name))) {
    throw new DocumentError("invalid_request");
  }
  if (input.externalAllowed !== undefined && typeof input.externalAllowed !== "boolean") {
    throw new DocumentError("invalid_request");
  }
  return {
    operationName,
    description: normalizeDescription(input.description),
    allowedParameters,
    requiredParameters,
    displayFields: normalizeFieldList(input.displayFields),
    externalAllowed: input.externalAllowed === true,
    timeoutMs: normalizeTimeout(input.timeoutMs),
  };
}

export function normalizeOperations(value: unknown) {
  if (!Array.isArray(value)) throw new DocumentError("invalid_request");
  const operations = value.map((item) => normalizeOperation(item as BusinessOperationInput));
  if (operations.length > OPERATIONS_MAX) throw new DocumentError("invalid_request");
  const names = new Set<string>();
  for (const operation of operations) {
    if (names.has(operation.operationName)) throw new DocumentError("invalid_request");
    names.add(operation.operationName);
  }
  return operations;
}

// 必填参数缺失判断：空串与 null 都算缺失，供「缺单号先追问」使用。
export function missingRequiredParameters(
  operation: Pick<UsableOperation, "requiredParameters">,
  args: Record<string, unknown>,
): string[] {
  return operation.requiredParameters.filter((name) => {
    const value = args[name];
    if (value === undefined || value === null) return true;
    return typeof value === "string" && !value.trim();
  });
}

// 只把参数白名单内的入参透传给远端，其余丢弃（含模型自造的字段）。
export function allowedArguments(
  operation: Pick<UsableOperation, "allowedParameters">,
  args: Record<string, unknown>,
): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const name of operation.allowedParameters) {
    if (args[name] !== undefined) out[name] = args[name];
  }
  return out;
}

// 单个字段值收敛为可安全展示、可安全外发的标量；对象 / 数组序列化后截断。
function scalarize(value: unknown): unknown {
  if (value === null || typeof value === "number" || typeof value === "boolean") return value;
  if (typeof value === "string") return value.length > FIELD_VALUE_MAX ? `${value.slice(0, FIELD_VALUE_MAX)}…` : value;
  let json: string;
  try {
    json = JSON.stringify(value) ?? "";
  } catch {
    return "";
  }
  return json.length > FIELD_VALUE_MAX ? `${json.slice(0, FIELD_VALUE_MAX)}…` : json;
}

// 按契约只保留可展示字段；非对象一律视为「无字段」。
export function trimFields(value: unknown, displayFields: readonly string[]): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) return {};
  const source = value as Record<string, unknown>;
  const out: Record<string, unknown> = {};
  for (const field of displayFields) {
    if (Object.prototype.hasOwnProperty.call(source, field)) out[field] = scalarize(source[field]);
  }
  return out;
}
