-- 审计补充「本次命中的能力」：新增可空 capability 列，仍不记录问题正文、密钥或片段明文。
-- 只做格式校验，能力清单由代码维护，避免数据库与代码枚举耦合。
-- 列级权限随表级 INSERT 授权自动生效，无需额外 GRANT。
ALTER TABLE eap.audit_events ADD COLUMN capability text
  CHECK (capability IS NULL OR capability ~ '^[a-z][a-z0-9_.]{1,63}$');
