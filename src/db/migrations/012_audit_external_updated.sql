-- 扩展审计事件类型：新增资料外发开关变更事件 document.external_updated。
-- 与发布/撤权一致，该事件必须关联文档，仅记录取值元数据，不含正文或密钥。

ALTER TABLE eap.audit_events DROP CONSTRAINT audit_events_event_type_check;
ALTER TABLE eap.audit_events DROP CONSTRAINT audit_events_document_required;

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
  'security.external_blocked'
));

ALTER TABLE eap.audit_events ADD CONSTRAINT audit_events_document_required CHECK (
  event_type NOT IN ('document.uploaded', 'document.deleted', 'document.published', 'document.revoked', 'document.external_updated')
  OR document_id IS NOT NULL
);
