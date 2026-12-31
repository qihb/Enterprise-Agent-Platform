-- 阶段 3：业务系统只读接入（登记式 MCP 注册表）。
-- 新增三张表：服务登记 business_mcp_services、接口契约 business_mcp_operations、服务级授权 business_mcp_grants；
-- 扩展审计事件类型：新增业务查询与服务登记 / 变更 / 停用四类事件。
-- 严格最小权限：所有新表回收 PUBLIC 权限，仅向 eap_v1_app 授予必需读写；审计保持只追加，不含业务正文。
-- 业务结果一律不落库（只把「本轮涉及哪些服务」记在会话消息上，供停用 / 撤权后历史证据不再外发）。

CREATE TABLE eap.business_mcp_services (
  id uuid PRIMARY KEY,
  name text NOT NULL CHECK (length(name) BETWEEN 1 AND 120),
  -- 远端只读服务地址：仅允许 http/https，不允许空白字符；是否允许私网地址由应用层再判定。
  endpoint text NOT NULL CHECK (
    endpoint ~ '^https?://' AND length(endpoint) BETWEEN 8 AND 500 AND endpoint !~ '[[:space:]]'
  ),
  transport text NOT NULL DEFAULT 'streamable_http' CHECK (transport IN ('streamable_http')),
  -- 登记后默认停用，必须显式启用才对外生效。
  status text NOT NULL DEFAULT 'disabled' CHECK (status IN ('enabled', 'disabled')),
  registered_by text NOT NULL CHECK (registered_by <> '' AND registered_by !~ '^[[:space:]]|[[:space:]]$'),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK (updated_at >= created_at)
);
CREATE INDEX business_mcp_services_status ON eap.business_mcp_services (status, created_at DESC, id DESC);

CREATE TABLE eap.business_mcp_operations (
  id uuid PRIMARY KEY,
  service_id uuid NOT NULL REFERENCES eap.business_mcp_services(id) ON DELETE CASCADE,
  -- 远端操作名，对应 MCP tool 名称，需满足 OpenAI function 命名规则。
  operation_name text NOT NULL CHECK (operation_name ~ '^[a-zA-Z0-9_-]{1,64}$'),
  description text NOT NULL DEFAULT '' CHECK (length(description) <= 500),
  -- 参数白名单：只允许把列内参数透传给远端；required_parameters 必须是白名单子集。
  allowed_parameters text[] NOT NULL DEFAULT ARRAY[]::text[],
  required_parameters text[] NOT NULL DEFAULT ARRAY[]::text[],
  CHECK (required_parameters <@ allowed_parameters),
  -- 可展示字段：远端返回后只保留这些字段，其余丢弃。
  display_fields text[] NOT NULL DEFAULT ARRAY[]::text[],
  -- 是否允许把该操作的结果交给外部模型；未标只出结构化卡片，不进模型上下文。
  external_allowed boolean NOT NULL DEFAULT false,
  timeout_ms integer NOT NULL DEFAULT 5000 CHECK (timeout_ms BETWEEN 500 AND 30000),
  -- 只读约束：本阶段仅允许只读操作，写入 / 审批 / 代办一律不可登记。
  read_only boolean NOT NULL DEFAULT true CHECK (read_only = true),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (service_id, operation_name),
  CHECK (updated_at >= created_at)
);
CREATE INDEX business_mcp_operations_service ON eap.business_mcp_operations (service_id, operation_name);

CREATE TABLE eap.business_mcp_grants (
  service_id uuid NOT NULL REFERENCES eap.business_mcp_services(id) ON DELETE CASCADE,
  subject_type text NOT NULL CHECK (subject_type IN ('user', 'department')),
  subject_id text NOT NULL CHECK (subject_id <> '' AND subject_id !~ '^[[:space:]]|[[:space:]]$'),
  can_use boolean NOT NULL DEFAULT false,
  granted_by text NOT NULL CHECK (granted_by <> '' AND granted_by !~ '^[[:space:]]|[[:space:]]$'),
  revoked_at timestamptz,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (service_id, subject_type, subject_id)
);
CREATE INDEX business_mcp_grants_subject_active ON eap.business_mcp_grants (subject_type, subject_id)
  WHERE can_use = true AND revoked_at IS NULL;

-- 会话消息标注本轮涉及的业务服务：服务停用或撤权后，历史轮次不再随新提问外发。
-- 只记服务标识，不落业务正文；与 messages / summaries 一致严格只追加。
ALTER TABLE eap.chat_messages ADD COLUMN service_ids text[]
  CHECK (service_ids IS NULL OR array_length(service_ids, 1) BETWEEN 1 AND 20);

-- 扩展审计事件类型：新增业务查询与服务登记 / 变更 / 停用四类事件，仍只追加且不含业务正文。
ALTER TABLE eap.audit_events DROP CONSTRAINT audit_events_event_type_check;
ALTER TABLE eap.audit_events ADD CONSTRAINT audit_events_event_type_check CHECK (event_type IN (
  'document.uploaded',
  'document.deleted',
  'document.queried',
  'document.published',
  'document.revoked',
  'document.external_updated',
  'auth.login',
  'auth.logout',
  'auth.session_revoked',
  'permission.upload_updated',
  'permission.role_updated',
  'security.denied',
  'security.external_blocked',
  'business.queried',
  'business.service_registered',
  'business.service_updated',
  'business.service_disabled'
));

REVOKE ALL ON eap.business_mcp_services, eap.business_mcp_operations, eap.business_mcp_grants FROM PUBLIC;
GRANT SELECT, INSERT, UPDATE ON eap.business_mcp_services TO eap_v1_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON eap.business_mcp_operations TO eap_v1_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON eap.business_mcp_grants TO eap_v1_app;
