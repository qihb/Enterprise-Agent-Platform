-- 阶段 1：企业身份接入、可撤销会话、分级上传权限与部门资料授权。
-- 严格遵守最小权限原则：所有新表回收 PUBLIC 权限，仅向 eap_v1_app 授予必需读写权限，审计表保持只追加。

CREATE TABLE eap.auth_sessions (
  id uuid PRIMARY KEY,
  session_hash text NOT NULL UNIQUE CHECK (session_hash ~ '^[a-f0-9]{64}$'),
  user_key text NOT NULL CHECK (user_key <> '' AND user_key !~ '^[[:space:]]|[[:space:]]$'),
  provider text NOT NULL CHECK (provider IN ('mock', 'feishu')),
  tenant_id text NOT NULL CHECK (tenant_id <> '' AND tenant_id !~ '^[[:space:]]|[[:space:]]$'),
  external_user_id text NOT NULL CHECK (external_user_id <> '' AND external_user_id !~ '^[[:space:]]|[[:space:]]$'),
  display_name text NOT NULL CHECK (length(display_name) BETWEEN 1 AND 120),
  department_ids text[] NOT NULL DEFAULT ARRAY[]::text[],
  org_verified_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL,
  revoked_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK (expires_at > created_at)
);
CREATE INDEX auth_sessions_user_active ON eap.auth_sessions (user_key) WHERE revoked_at IS NULL;

CREATE TABLE eap.user_platform_roles (
  user_key text NOT NULL CHECK (user_key <> '' AND user_key !~ '^[[:space:]]|[[:space:]]$'),
  role text NOT NULL CHECK (role IN ('platform_admin', 'dept_admin')),
  scope_department_id text NOT NULL DEFAULT '' CHECK (
    (role = 'platform_admin' AND scope_department_id = '')
    OR (role = 'dept_admin' AND scope_department_id <> '' AND scope_department_id !~ '^[[:space:]]|[[:space:]]$')
  ),
  can_delegate_upload boolean NOT NULL DEFAULT false CHECK (role = 'dept_admin' OR can_delegate_upload = false),
  granted_by text NOT NULL CHECK (granted_by <> '' AND granted_by !~ '^[[:space:]]|[[:space:]]$'),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (user_key, role, scope_department_id)
);
CREATE INDEX user_platform_roles_user ON eap.user_platform_roles (user_key);

CREATE TABLE eap.upload_permissions (
  user_key text PRIMARY KEY CHECK (user_key <> '' AND user_key !~ '^[[:space:]]|[[:space:]]$'),
  can_upload boolean NOT NULL DEFAULT false,
  granted_by text NOT NULL CHECK (granted_by <> '' AND granted_by !~ '^[[:space:]]|[[:space:]]$'),
  updated_at timestamptz NOT NULL DEFAULT now()
);

-- 扩展文档表：支持私有/部门共享范围、发布留痕、密级与外发许可开关（默认私有、默认不外发）。
ALTER TABLE eap.documents
  ADD COLUMN share_scope text NOT NULL DEFAULT 'private' CHECK (share_scope IN ('private', 'department')),
  ADD COLUMN department_id text CHECK (department_id IS NULL OR (department_id <> '' AND department_id !~ '^[[:space:]]|[[:space:]]$')),
  ADD COLUMN published_by text CHECK (published_by IS NULL OR (published_by <> '' AND published_by !~ '^[[:space:]]|[[:space:]]$')),
  ADD COLUMN published_at timestamptz;

ALTER TABLE eap.documents ADD CONSTRAINT documents_share_scope_consistency CHECK (
  (share_scope = 'private' AND department_id IS NULL AND published_at IS NULL)
  OR (share_scope = 'department' AND department_id IS NOT NULL AND published_at IS NOT NULL)
);

ALTER TABLE eap.documents DROP CONSTRAINT documents_classification_check;
ALTER TABLE eap.documents ADD CONSTRAINT documents_classification_check
  CHECK (classification IN ('internal', 'confidential', 'restricted'));

ALTER TABLE eap.documents DROP CONSTRAINT documents_external_allowed_check;

CREATE INDEX documents_department_shared ON eap.documents (department_id, created_at DESC, id DESC)
  WHERE status = 'stored' AND share_scope = 'department';

-- 扩展 ACL 表：支持用户或部门主体，并支持可追溯撤权。
ALTER TABLE eap.document_acl
  ADD COLUMN subject_type text NOT NULL DEFAULT 'user' CHECK (subject_type IN ('user', 'department')),
  ADD COLUMN revoked_at timestamptz;

ALTER TABLE eap.document_acl DROP CONSTRAINT document_acl_pkey;
ALTER TABLE eap.document_acl ADD PRIMARY KEY (document_id, subject_type, subject_id);

CREATE INDEX document_acl_subject_active ON eap.document_acl (subject_type, subject_id)
  WHERE can_read = true AND revoked_at IS NULL;

-- 扩展审计事件类型：新增登录退出、权限变更、资料发布撤权、越权与外发拦截事件，仍只追加且不含正文或密钥。
ALTER TABLE eap.audit_events DROP CONSTRAINT audit_events_event_type_check;
ALTER TABLE eap.audit_events DROP CONSTRAINT audit_events_document_required;

ALTER TABLE eap.audit_events ADD CONSTRAINT audit_events_event_type_check CHECK (event_type IN (
  'document.uploaded',
  'document.deleted',
  'document.queried',
  'document.published',
  'document.revoked',
  'auth.login',
  'auth.logout',
  'auth.session_revoked',
  'permission.upload_updated',
  'permission.role_updated',
  'security.denied',
  'security.external_blocked'
));

ALTER TABLE eap.audit_events ADD CONSTRAINT audit_events_document_required CHECK (
  event_type NOT IN ('document.uploaded', 'document.deleted', 'document.published', 'document.revoked')
  OR document_id IS NOT NULL
);

REVOKE ALL ON eap.auth_sessions, eap.user_platform_roles, eap.upload_permissions FROM PUBLIC;
GRANT SELECT, INSERT, UPDATE ON eap.auth_sessions TO eap_v1_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON eap.user_platform_roles TO eap_v1_app;
GRANT SELECT, INSERT, UPDATE ON eap.upload_permissions TO eap_v1_app;
GRANT UPDATE (share_scope, department_id, published_by, published_at, classification, external_allowed) ON eap.documents TO eap_v1_app;
GRANT UPDATE (can_read, revoked_at) ON eap.document_acl TO eap_v1_app;
