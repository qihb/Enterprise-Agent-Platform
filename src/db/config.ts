import { homedir } from "node:os";
import { isAbsolute, join, normalize, relative } from "node:path";
import { DocumentError } from "../modules/documents/errors";

export type EmbeddingProviderName = "local" | "api";
export type EmbeddingConfig = {
  provider: EmbeddingProviderName;
  model: string;
  dimensions: number;
  host: string;
  cacheDir: string;
  baseUrl: string;
  apiKey: string;
};

// 生成（L1）用的外部大模型，OpenAI 兼容；密钥留空即视为未启用，不影响其余功能。
// fastModel 供追问改写与滚动摘要等轻任务复用（未单独配置时回落到主模型）。
export type LlmConfig = {
  baseUrl: string;
  model: string;
  fastModel: string;
  apiKey: string;
};

export type AuthProviderName = "mock" | "feishu";
export type AuthConfig = {
  provider: AuthProviderName;
  orgRefreshSeconds: number;
  sessionTtlSeconds: number;
  feishu: {
    appId: string;
    appSecret: string;
    redirectUri: string;
    baseUrl: string;
  };
};

// 业务系统只读接入（登记式 MCP 注册表）。
// identitySigningKey 为空视为该能力整体关闭：不登记、不可用、不取数。
// credentialKey 为服务访问凭证（如 Bearer 令牌）的独立加密主密钥；留空表示不接受凭证（无凭证服务不受影响）。
export type McpConfig = {
  identitySigningKey: string;
  credentialKey: string;
  connectTimeoutMs: number;
};

export function databaseUrl(value: string | undefined) {
  try {
    const url = new URL(value ?? "");
    if (!["postgres:", "postgresql:"].includes(url.protocol)
      || !["127.0.0.1", "localhost", "[::1]"].includes(url.hostname)
      || !["/eap_v1_local", "/eap_v1_test"].includes(url.pathname)
      || !url.username || url.search || url.hash) {
      throw new Error();
    }
    return value!;
  } catch {
    throw new DocumentError("not_configured");
  }
}

function httpUrl(value: string, allowEmpty = false) {
  if (!value && allowEmpty) return "";
  try {
    const url = new URL(value);
    if (!["http:", "https:"].includes(url.protocol)) throw new Error();
    return value.replace(/\/+$/, "");
  } catch {
    throw new DocumentError("not_configured");
  }
}

export function embeddingConfig(env: Record<string, string | undefined> = process.env): EmbeddingConfig {
  const provider = env.EMBEDDING_PROVIDER?.trim() || "local";
  if (provider !== "local" && provider !== "api") throw new DocumentError("not_configured");
  const model = env.EMBEDDING_MODEL?.trim() || "Xenova/bge-small-zh-v1.5";
  const dimensions = Number(env.EMBEDDING_DIMENSIONS?.trim() || "512");
  const cacheDir = env.EMBEDDING_CACHE_DIR?.trim()
    || join(homedir(), ".cache/enterprise-agent-platform/embeddings");
  if (!model || model.length > 200 || /\s/.test(model)
    || !Number.isInteger(dimensions) || dimensions < 1 || dimensions > 4096 || !isAbsolute(cacheDir)) {
    throw new DocumentError("not_configured");
  }
  const host = httpUrl(env.EMBEDDING_HOST?.trim() || "https://huggingface.co");
  const baseUrl = httpUrl(env.EMBEDDING_BASE_URL?.trim() ?? "", true);
  if (provider === "api" && !baseUrl) throw new DocumentError("not_configured");
  return { provider, model, dimensions, host, cacheDir: normalize(cacheDir),
    baseUrl, apiKey: env.EMBEDDING_API_KEY ?? "" };
}

export function llmConfig(env: Record<string, string | undefined> = process.env): LlmConfig {
  const model = env.DEEPSEEK_MODEL?.trim() || "deepseek-chat";
  if (!model || model.length > 200 || /\s/.test(model)) throw new DocumentError("not_configured");
  // 轻任务模型可选：留空即复用主模型，便于按需切到更便宜的模型。
  const fastModel = env.LLM_FAST_MODEL?.trim() || model;
  if (!fastModel || fastModel.length > 200 || /\s/.test(fastModel)) throw new DocumentError("not_configured");
  return {
    baseUrl: httpUrl(env.DEEPSEEK_BASE_URL?.trim() || "https://api.deepseek.com"),
    model,
    fastModel,
    apiKey: env.DEEPSEEK_API_KEY?.trim() ?? "",
  };
}

export function authConfig(env: Record<string, string | undefined> = process.env): AuthConfig {
  const isProd = env.NODE_ENV === "production";
  const rawProvider = env.AUTH_PROVIDER?.trim() || (isProd ? "feishu" : "mock");
  if (rawProvider !== "mock" && rawProvider !== "feishu") throw new DocumentError("not_configured");
  if (isProd && rawProvider === "mock") throw new DocumentError("not_configured");
  const orgRefreshSeconds = Number(env.AUTH_ORG_REFRESH_SECONDS?.trim() || "300");
  const sessionTtlSeconds = Number(env.AUTH_SESSION_TTL_SECONDS?.trim() || String(8 * 3600));
  if (!Number.isInteger(orgRefreshSeconds) || orgRefreshSeconds < 0 || orgRefreshSeconds > 86400
    || !Number.isInteger(sessionTtlSeconds) || sessionTtlSeconds < 60 || sessionTtlSeconds > 30 * 86400) {
    throw new DocumentError("not_configured");
  }
  const appId = env.FEISHU_APP_ID?.trim() ?? "";
  const appSecret = env.FEISHU_APP_SECRET?.trim() ?? "";
  const redirectUri = httpUrl(env.FEISHU_REDIRECT_URI?.trim() || "http://127.0.0.1:3000/api/auth/callback");
  const baseUrl = httpUrl(env.FEISHU_BASE_URL?.trim() || "https://open.feishu.cn");
  if (rawProvider === "feishu" && (!appId || !appSecret)) throw new DocumentError("not_configured");
  return {
    provider: rawProvider,
    orgRefreshSeconds,
    sessionTtlSeconds,
    feishu: { appId, appSecret, redirectUri, baseUrl },
  };
}

// 身份凭证签名密钥、访问凭证加密密钥与传输连接超时：密钥留空即对应能力关闭；一旦给出必须是 64 位十六进制。
export function mcpConfig(env: Record<string, string | undefined> = process.env): McpConfig {
  const raw = env.MCP_IDENTITY_SIGNING_KEY?.trim() ?? "";
  if (raw && !/^[a-f0-9]{64}$/i.test(raw)) throw new DocumentError("not_configured");
  // 访问凭证加密密钥：独立于文档加密与身份签名，避免混用；留空表示不接受凭证。
  const credentialRaw = env.MCP_CREDENTIAL_KEY?.trim() ?? "";
  if (credentialRaw && !/^[a-f0-9]{64}$/i.test(credentialRaw)) throw new DocumentError("not_configured");
  const connectTimeoutMs = Number(env.MCP_CONNECT_TIMEOUT_MS?.trim() || "10000");
  if (!Number.isInteger(connectTimeoutMs) || connectTimeoutMs < 500 || connectTimeoutMs > 60000) {
    throw new DocumentError("not_configured");
  }
  return {
    identitySigningKey: raw.toLowerCase(),
    credentialKey: credentialRaw.toLowerCase(),
    connectTimeoutMs,
  };
}

export function readConfig(env: Record<string, string | undefined> = process.env) {
  const connectionString = databaseUrl(env.DATABASE_URL);
  const encryptionKey = env.DOCUMENT_ENCRYPTION_KEY ?? "";
  const directory = env.DOCUMENT_STORAGE_DIR?.trim() || join(homedir(), ".local/share/enterprise-agent-platform/documents");
  const inside = relative(process.cwd(), normalize(directory));
  if (!/^[a-f0-9]{64}$/i.test(encryptionKey) || !isAbsolute(directory)
    || inside === "" || (!inside.startsWith("..") && !isAbsolute(inside))) {
    throw new DocumentError("not_configured");
  }
  return { connectionString, encryptionKey, storageDirectory: normalize(directory),
    embedding: embeddingConfig(env), llm: llmConfig(env), auth: authConfig(env), mcp: mcpConfig(env) };
}
