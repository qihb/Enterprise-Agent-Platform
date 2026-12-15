-- 资料类型标签：解析后按文件名自动打标，允许人工修正。
-- 与 008 一致，只做格式校验，类型清单由代码维护，避免数据库与代码枚举耦合。
ALTER TABLE eap.documents ADD COLUMN document_type text
  CHECK (document_type IS NULL OR (length(document_type) BETWEEN 1 AND 16));
GRANT UPDATE (document_type) ON eap.documents TO eap_v1_app;
