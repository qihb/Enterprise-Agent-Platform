-- 问答成本 / 可观测补计数：在审计事件上新增可空 metrics（jsonb）列，记录本次问答的
-- 模型调用次数（modelCalls）/ 取数次数（toolCalls）/ 引用条数（citations），用于成本预算与回归对比。
-- 与 008 一致，只做格式校验（必须是 JSON 对象），字段清单由代码维护，避免数据库与代码枚举耦合。
-- 仍不记录问题正文、密钥或片段明文；列级权限随表级 INSERT 授权自动生效，无需额外 GRANT。
ALTER TABLE eap.audit_events ADD COLUMN metrics jsonb
  CHECK (metrics IS NULL OR jsonb_typeof(metrics) = 'object');
