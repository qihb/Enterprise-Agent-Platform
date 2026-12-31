import { describe, expect, it } from "vitest";

const modulePath = "./config";
const valid = {
  DATABASE_URL: "postgresql://eap_v1_app:fake-secret@127.0.0.1:5432/eap_v1_local",
  DOCUMENT_STORAGE_DIR: "/tmp/eap-config-test",
  DOCUMENT_ENCRYPTION_KEY: "ab".repeat(32),
};

describe("服务端数据库与存储配置", () => {
  it("缺配置时明确拒绝连接", async () => {
    const { readConfig } = await import(modulePath);
    expect(() => readConfig({})).toThrow();
  });
  it("接受隔离本地库和仓库外目录", async () => {
    const { readConfig } = await import(modulePath);
    expect(readConfig(valid)).toMatchObject({ storageDirectory: valid.DOCUMENT_STORAGE_DIR });
  });
  it("模板中留空的存储目录使用仓库外默认值", async () => {
    const { readConfig } = await import(modulePath);
    expect(readConfig({ ...valid, DOCUMENT_STORAGE_DIR: "" }).storageDirectory)
      .toContain(".local/share/enterprise-agent-platform/documents");
  });
  it.each([
    { DATABASE_URL: "postgresql://user:fake-secret@evil.example/eap_v1_local" },
    { DATABASE_URL: "postgresql://user:fake-secret@localhost/postgres" },
    { DATABASE_URL: "not-a-url-with-fake-secret" },
    { DOCUMENT_ENCRYPTION_KEY: "bad-key" },
    { DOCUMENT_STORAGE_DIR: process.cwd() },
  ])("拒绝危险或错误配置，不回显原始值 %j", async (overrides) => {
    const { readConfig } = await import(modulePath);
    try {
      readConfig({ ...valid, ...overrides });
      expect.fail("必须拒绝无效配置");
    } catch (error) {
      expect(error).toMatchObject({ code: "not_configured" });
      expect(String(error)).not.toMatch(/fake-secret|evil\.example|bad-key/);
    }
  });

  it("默认使用本地 bge-small-zh-v1.5 与仓库外缓存目录", async () => {
    const { readConfig } = await import(modulePath);
    const { embedding } = readConfig(valid);
    expect(embedding).toMatchObject({
      provider: "local", model: "Xenova/bge-small-zh-v1.5", dimensions: 512,
      host: "https://huggingface.co", baseUrl: "", apiKey: "",
    });
    expect(embedding.cacheDir).toContain(".cache/enterprise-agent-platform/embeddings");
  });

  it("接受可切换的 API 语义指纹配置并去掉多余斜杠", async () => {
    const { readConfig } = await import(modulePath);
    const { embedding } = readConfig({ ...valid,
      EMBEDDING_PROVIDER: "api", EMBEDDING_BASE_URL: "https://embed.example/v1/",
      EMBEDDING_MODEL: "bge-m3", EMBEDDING_DIMENSIONS: "4", EMBEDDING_API_KEY: "k" });
    expect(embedding).toEqual({ provider: "api", model: "bge-m3", dimensions: 4,
      host: "https://huggingface.co", baseUrl: "https://embed.example/v1", apiKey: "k",
      cacheDir: embedding.cacheDir });
  });

  it("默认使用 DeepSeek 外部接口，密钥留空即视为未启用", async () => {
    const { readConfig } = await import(modulePath);
    const { llm } = readConfig(valid);
    expect(llm).toEqual({ baseUrl: "https://api.deepseek.com", model: "deepseek-chat", fastModel: "deepseek-chat", apiKey: "" });
  });

  it("接受 DeepSeek 覆盖配置并去掉多余斜杠", async () => {
    const { readConfig } = await import(modulePath);
    const { llm } = readConfig({ ...valid,
      DEEPSEEK_BASE_URL: "https://api.deepseek.com/v1/", DEEPSEEK_MODEL: "deepseek-reasoner", DEEPSEEK_API_KEY: "  sk-test  " });
    expect(llm).toEqual({ baseUrl: "https://api.deepseek.com/v1", model: "deepseek-reasoner", fastModel: "deepseek-reasoner", apiKey: "sk-test" });
  });

  it("可单独指定轻任务模型，留空则回落主模型", async () => {
    const { readConfig } = await import(modulePath);
    const { llm } = readConfig({ ...valid, DEEPSEEK_MODEL: "deepseek-reasoner", LLM_FAST_MODEL: "deepseek-chat" });
    expect(llm).toMatchObject({ model: "deepseek-reasoner", fastModel: "deepseek-chat" });
  });

  it.each([
    { DEEPSEEK_MODEL: "bad model" },
    { DEEPSEEK_BASE_URL: "ftp://llm.example" },
  ])("拒绝无效的外部大模型配置 %j", async (overrides) => {
    const { readConfig } = await import(modulePath);
    try {
      readConfig({ ...valid, ...overrides });
      expect.fail("必须拒绝无效配置");
    } catch (error) {
      expect(error).toMatchObject({ code: "not_configured" });
    }
  });

  it.each([
    { EMBEDDING_PROVIDER: "remote" },
    { EMBEDDING_PROVIDER: "api" },
    { EMBEDDING_DIMENSIONS: "0" },
    { EMBEDDING_DIMENSIONS: "4.5" },
    { EMBEDDING_MODEL: "bad model" },
    { EMBEDDING_HOST: "ftp://mirror.example" },
    { EMBEDDING_CACHE_DIR: "relative/cache" },
  ])("拒绝无效的语义指纹配置 %j", async (overrides) => {
    const { readConfig } = await import(modulePath);
    try {
      readConfig({ ...valid, ...overrides });
      expect.fail("必须拒绝无效配置");
    } catch (error) {
      expect(error).toMatchObject({ code: "not_configured" });
    }
  });

  it("非生产环境默认使用隔离测试身份源，生产环境禁止 mock 且校验飞书配置", async () => {
    const { authConfig } = await import(modulePath);
    expect(authConfig({ NODE_ENV: "development" })).toMatchObject({ provider: "mock", orgRefreshSeconds: 300 });
    expect(() => authConfig({ NODE_ENV: "production", AUTH_PROVIDER: "mock" })).toThrow();
    expect(() => authConfig({ NODE_ENV: "production", AUTH_PROVIDER: "feishu" })).toThrow();
    expect(authConfig({
      NODE_ENV: "production", AUTH_PROVIDER: "feishu",
      FEISHU_APP_ID: "cli_123", FEISHU_APP_SECRET: "sec_456",
    })).toMatchObject({
      provider: "feishu",
      feishu: { appId: "cli_123", appSecret: "sec_456", baseUrl: "https://open.feishu.cn" },
    });
  });

  it("业务只读接入：密钥留空即关闭，给出必须是 64 位十六进制且小写归一", async () => {
    const { mcpConfig } = await import(modulePath);
    expect(mcpConfig({})).toEqual({ identitySigningKey: "", credentialKey: "", connectTimeoutMs: 10000 });
    const key = "AB".repeat(32);
    expect(mcpConfig({ MCP_IDENTITY_SIGNING_KEY: key, MCP_CREDENTIAL_KEY: key }))
      .toMatchObject({ identitySigningKey: "ab".repeat(32), credentialKey: "ab".repeat(32) });
  });

  it.each([
    { MCP_IDENTITY_SIGNING_KEY: "bad-key" },
    { MCP_CREDENTIAL_KEY: "bad-key" },
    { MCP_CONNECT_TIMEOUT_MS: "10" },
  ])("拒绝无效的业务只读接入配置 %j", async (overrides) => {
    const { mcpConfig } = await import(modulePath);
    expect(() => mcpConfig(overrides)).toThrowError(expect.objectContaining({ code: "not_configured" }));
  });
});
