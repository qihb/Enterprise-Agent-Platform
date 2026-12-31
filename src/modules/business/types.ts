// 业务系统只读接入（登记式 MCP 注册表）的领域类型。
// 口径：管理员登记服务与只读契约；员工提问时平台按登记好的契约取数，并把员工身份带给源端，
// 由源端按其权限返回结果。业务正文一律不落库、不进知识索引。

export type ServiceStatus = "enabled" | "disabled";
export type ServiceTransport = "streamable_http";
export type GrantSubjectType = "user" | "department";

// 接口契约：登记后可展示给模型 / 画面的只读操作说明。
export type BusinessOperationRecord = {
  id: string;
  serviceId: string;
  operationName: string;
  description: string;
  allowedParameters: string[];
  requiredParameters: string[];
  displayFields: string[];
  externalAllowed: boolean;
  timeoutMs: number;
  readOnly: true;
};

export type BusinessServiceRecord = {
  id: string;
  name: string;
  endpoint: string;
  transport: ServiceTransport;
  status: ServiceStatus;
  registeredBy: string;
  createdAt: string;
  updatedAt: string;
  // 凭证回显提示（如「Bearer ****a1b2」）；null 表示该服务无需凭证。绝不回显明文。
  credentialHint: string | null;
  operations: BusinessOperationRecord[];
};

// 服务访问凭证输入：none 表示无凭证 / 清除；bearer 表示随请求头带 Bearer 令牌。
// 登记时缺省视为 none；更新时缺省（undefined）表示「保持不变」。
export type BusinessCredentialInput =
  | { scheme: "none" }
  | { scheme: "bearer"; token: string };

export type BusinessGrantRecord = {
  serviceId: string;
  subjectType: GrantSubjectType;
  subjectId: string;
  canUse: boolean;
  grantedBy: string;
  revokedAt: string | null;
  updatedAt: string;
};

// 管理员登记 / 修改服务时的契约输入（未归一化，由 contract.ts 校验）。
export type BusinessOperationInput = {
  operationName: string;
  description?: string;
  allowedParameters?: string[];
  requiredParameters?: string[];
  displayFields?: string[];
  externalAllowed?: boolean;
  timeoutMs?: number;
};

export type BusinessServiceInput = {
  name: string;
  endpoint: string;
  operations: BusinessOperationInput[];
  credential?: BusinessCredentialInput;
};

export type BusinessServiceUpdateInput = {
  name?: string;
  endpoint?: string;
  status?: ServiceStatus;
  operations?: BusinessOperationInput[];
  // 缺省（undefined）表示保持现有凭证不变；none 表示清除；bearer 表示更新为新令牌。
  credential?: BusinessCredentialInput;
};

// 员工侧可用操作视图：只暴露白名单内的只读操作，携带取数所需的稳定字段。
export type UsableOperation = {
  serviceId: string;
  serviceName: string;
  endpoint: string;
  operationName: string;
  description: string;
  allowedParameters: readonly string[];
  requiredParameters: readonly string[];
  displayFields: readonly string[];
  externalAllowed: boolean;
  timeoutMs: number;
};

// 一次业务查询的对外结果：只含契约允许展示的字段。
// status 为 ok 以外的取值时统一对外展示「未查到可展示记录」，不透露记录是否存在。
export type BusinessQueryStatus = "ok" | "not_found" | "denied" | "error" | "need_clarify";

export type BusinessQueryResult = {
  serviceId: string;
  serviceName: string;
  operationName: string;
  description: string;
  status: BusinessQueryStatus;
  fields: Record<string, unknown>;
  queriedAt: string;
  // 契约标了「允许外发」且取数成功时，结果才随模型上下文外发；否则只出结构化卡片。
  externalized: boolean;
  // 合成数据（模拟 OA）标记，供画面提示「测试数据」。
  synthetic: boolean;
  // 缺参需追问时给出的必填参数名（不含业务正文）。
  missingParameters?: readonly string[];
};

// 无权与不存在统一对外的文案，不透露记录是否存在。
export const NO_VISIBLE_RECORD_TEXT = "未查到可展示记录";
