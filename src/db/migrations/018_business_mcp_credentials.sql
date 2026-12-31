-- 阶段 3 补充：业务服务访问凭证（加密存储）。
-- 新增两列：credential_cipher（加密后的凭证密文）与 credential_hint（回显提示，如「Bearer ****a1b2」）。
-- 两列可空且必须同空或同不空：空表示「该服务无需凭证」，不影响既有 mock OA 登记（无凭证）。
-- 凭证属密钥：加密存储、审计不落、接口与页面不回显明文、不进日志。
-- 应用账号的表级 SELECT/INSERT/UPDATE 权限自动覆盖新列，无需追加授权。

ALTER TABLE eap.business_mcp_services
  ADD COLUMN credential_cipher bytea,
  ADD COLUMN credential_hint text,
  ADD CONSTRAINT business_mcp_services_credential_pair
    CHECK ((credential_cipher IS NULL) = (credential_hint IS NULL)),
  ADD CONSTRAINT business_mcp_services_credential_cipher_size
    CHECK (credential_cipher IS NULL OR length(credential_cipher) BETWEEN 28 AND 4096),
  ADD CONSTRAINT business_mcp_services_credential_hint_size
    CHECK (credential_hint IS NULL OR length(credential_hint) BETWEEN 1 AND 200);
