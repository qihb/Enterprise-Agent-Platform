import { createRequire } from "node:module";
import { join } from "node:path";
import { LocalStorage } from "../adapters/storage/local";
import { SdkMcpCaller } from "../adapters/mcp/client";
import { FeishuIdentityProvider } from "../modules/auth/feishu-provider";
import { MockIdentityProvider } from "../modules/auth/mock-provider";
import { PgAuth } from "../modules/auth/repository";
import { AuthService } from "../modules/auth/service";
import type { ActorContext } from "../modules/auth/types";
import { PgBusiness } from "../modules/business/repository";
import { BusinessService, businessTooling } from "../modules/business/service";
import { DocumentError } from "../modules/documents/errors";
import { DocumentService } from "../modules/documents/service";
import { PageCrypto } from "../modules/parsing/crypto";
import { ParsingService } from "../modules/parsing/service";
import { ChunkCrypto } from "../modules/qa/crypto";
import { embeddingProvider } from "../modules/qa/embedding";
import { fastLlmProvider, llmProvider } from "../modules/qa/llm";
import { QaService } from "../modules/qa/service";
import { LEGACY_LOCAL_ACTOR, type DocumentAccessScope } from "./authz";
import { PgChat } from "./chat-repository";
import { readConfig } from "./config";
import { PgParsing } from "./parsing-repository";
import { PgQa } from "./qa-repository";
import { PgDocuments, type SqlPool } from "./repository";

type PoolInstance = SqlPool & { on(event: "error", handler: () => void): void };
type PgDriver = { Pool: new (options: Record<string, unknown>) => PoolInstance };
const globals = globalThis as typeof globalThis & { eapPool?: { url: string; pool: PoolInstance } };

export function databaseDriver(): PgDriver {
  try {
    const fromProject = createRequire(join(process.cwd(), "package.json"));
    const manifest = fromProject("./package.json") as { dependencies?: { pg?: string } };
    if (!manifest.dependencies?.pg) throw new DocumentError("not_configured");
    return fromProject("pg") as PgDriver;
  } catch {
    throw new DocumentError("not_configured");
  }
}

async function ensurePool() {
  const config = readConfig();
  if (!globals.eapPool) {
    // Refuse undeclared residual packages; never install or migrate at runtime.
    const driver = databaseDriver();
    const pool = new driver.Pool({
      connectionString: config.connectionString,
      max: 3, connectionTimeoutMillis: 3000, idleTimeoutMillis: 10000,
      statement_timeout: 5000, query_timeout: 7000,
    });
    pool.on("error", () => {});
    globals.eapPool = { url: config.connectionString, pool };
  }
  if (globals.eapPool.url !== config.connectionString) throw new DocumentError("not_configured");
  const repository = new PgDocuments(globals.eapPool.pool);
  await repository.check();
  return { config, pool: globals.eapPool.pool, repository };
}

function toScope(actor?: ActorContext): DocumentAccessScope {
  return actor
    ? { userKey: actor.userKey, departmentIds: actor.departmentIds, managedDepartmentIds: actor.managedDepartmentIds }
    : LEGACY_LOCAL_ACTOR;
}

export async function authService() {
  const { config, pool } = await ensurePool();
  const provider = config.auth.provider === "feishu"
    ? new FeishuIdentityProvider(config.auth.feishu)
    : new MockIdentityProvider();
  return new AuthService(provider, new PgAuth(pool), {
    orgRefreshSeconds: config.auth.orgRefreshSeconds,
    sessionTtlSeconds: config.auth.sessionTtlSeconds,
    bootstrapAdminKey: process.env.FEISHU_BOOTSTRAP_ADMIN_KEY,
  });
}

export async function documentService(actor?: ActorContext) {
  const { config, repository } = await ensurePool();
  return new DocumentService(repository, new LocalStorage(config.storageDirectory, config.encryptionKey), actor);
}

export async function parsingService(actor?: ActorContext) {
  const { config, pool } = await ensurePool();
  return new ParsingService(new PgParsing(pool), new PageCrypto(config.encryptionKey), toScope(actor));
}

export async function qaService(actor?: ActorContext) {
  const { config, pool, repository } = await ensurePool();
  const documents = new DocumentService(repository, new LocalStorage(config.storageDirectory, config.encryptionKey), actor);
  return new QaService(
    new PgQa(pool, toScope(actor)),
    new ChunkCrypto(config.encryptionKey),
    embeddingProvider(config.embedding),
    llmProvider(config.llm),
    () => documents.list(),
    {
      externalEmbedding: config.embedding.provider === "api",
      fastLlm: fastLlmProvider(config.llm),
      // 业务只读接入：按当前员工可用操作组装只读工具；能力未配置或装配失败时整体退化为无。
      business: actor ? async () => {
        const service = await businessService();
        const operations = await service.usableOperations(actor);
        const tooling = businessTooling(service, actor, operations);
        return {
          tools: tooling.tools,
          results: tooling.results,
          usableServiceIds: await service.usableServiceIds(actor),
        };
      } : undefined,
    },
  );
}

// 聊天记忆仓储：按登录用户隔离；HTTP 路由一律传入服务端校验后的真实 ActorContext。
export async function chatRepository(actor?: ActorContext) {
  const { config, pool } = await ensurePool();
  return new PgChat(pool, actor?.userKey ?? LEGACY_LOCAL_ACTOR.userKey, config.encryptionKey);
}

// 业务服务注册表与只读取数：身份凭证签名密钥缺省时该能力整体关闭（可用服务为空、不取数）；
// 访问凭证加密密钥缺省时不接受凭证（无凭证的服务不受影响）。
export async function businessService() {
  const { config, pool } = await ensurePool();
  return new BusinessService(
    new PgBusiness(pool),
    new SdkMcpCaller({ connectTimeoutMs: config.mcp.connectTimeoutMs }),
    config.mcp.identitySigningKey,
    config.mcp.credentialKey,
  );
}
