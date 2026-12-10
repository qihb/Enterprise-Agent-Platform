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
export type LlmConfig = {
  baseUrl: string;
  model: string;
  apiKey: string;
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
  return {
    baseUrl: httpUrl(env.DEEPSEEK_BASE_URL?.trim() || "https://api.deepseek.com"),
    model,
    apiKey: env.DEEPSEEK_API_KEY?.trim() ?? "",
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
    embedding: embeddingConfig(env), llm: llmConfig(env) };
}
