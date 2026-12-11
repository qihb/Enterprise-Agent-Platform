-- 资料问答（检索增强）审计事件：新增问答事件类型 document.queried。
-- 跨资料库问答没有单一文档，故放宽 document_id 非空；生命周期事件仍必须关联文档并按 (document_id, event_type) 唯一。
-- 问答事件不存储问题正文、检索片段明文或任何密钥。
ALTER TABLE eap.audit_events DROP CONSTRAINT audit_events_document_id_event_type_key;
ALTER TABLE eap.audit_events DROP CONSTRAINT audit_events_event_type_check;
ALTER TABLE eap.audit_events ALTER COLUMN document_id DROP NOT NULL;
ALTER TABLE eap.audit_events ADD CONSTRAINT audit_events_event_type_check
  CHECK (event_type IN ('document.uploaded','document.deleted','document.queried'));
ALTER TABLE eap.audit_events ADD CONSTRAINT audit_events_document_required
  CHECK (event_type = 'document.queried' OR document_id IS NOT NULL);
CREATE UNIQUE INDEX audit_events_lifecycle ON eap.audit_events (document_id, event_type)
  WHERE event_type IN ('document.uploaded','document.deleted');
