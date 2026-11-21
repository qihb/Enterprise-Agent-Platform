import { setTimeout as delay } from "node:timers/promises";
import { createRequire } from "node:module";
import { readConfig } from "../../db/config";
import { PgDocuments, type SqlPool } from "../../db/repository";
import { PgParsing } from "../../db/parsing-repository";
import { LocalStorage } from "../../adapters/storage/local";
import { PageCrypto } from "./crypto";
import { runParser } from "./runner";
import type { ParseErrorCode } from "./types";
import { DocumentError } from "../documents/errors";

export async function worker(once = false) {
  const config = readConfig();
  const { Pool } = createRequire(import.meta.url)("pg");
  const pool = new Pool({ connectionString: config.connectionString, max: 2,
    connectionTimeoutMillis: 3000, statement_timeout: 5000, query_timeout: 7000 }) as SqlPool & {
      on(event: string, callback: () => void): void; end(): Promise<void>;
    };
  pool.on("error", () => {});
  const controller = new AbortController();
  const stop = () => controller.abort();
  process.once("SIGINT", stop);
  process.once("SIGTERM", stop);
  try {
    const documents = new PgDocuments(pool);
    await documents.check();
    const repository = new PgParsing(pool);
    const storage = new LocalStorage(config.storageDirectory, config.encryptionKey);
    const crypto = new PageCrypto(config.encryptionKey);
    console.log("PDF 解析后台已启动；并发 1，等待已授权任务。");
    do {
      const claim = await repository.claim();
      if (claim) {
        try {
          // Verify authorization again around file I/O; the final transaction checks once more.
          if (!await documents.find(claim.documentId)) continue;
          const bytes = await storage.read(claim.storageKey);
          if (!await documents.find(claim.documentId)) continue;
          const result = await runParser(bytes, { signal: controller.signal });
          const published = await repository.publish(claim, result.pages, crypto);
          console.log(`解析任务${published ? "完成" : "已停用或过期"}；峰值 RSS ${Math.round(result.rssBytes / 1048576)} MiB。`);
        } catch (error) {
          // An uncertain commit is reconciled by durable task state, never overwritten with failure.
          if (error instanceof DocumentError && error.code === "save_uncertain") {
            console.error("解析提交结果待确认，将依据持久化任务恢复。");
          } else {
            const code = (error as { code?: string }).code;
            const allowed = ["invalid_pdf", "password_required", "limit_exceeded", "timeout"];
            const safe: ParseErrorCode = allowed.includes(code ?? "") ? code as ParseErrorCode
              : error instanceof DocumentError && ["storage_failed", "not_found"].includes(error.code) ? "storage_failed" : "worker_failed";
            await repository.fail(claim, safe);
            console.error(`解析任务未完成：${safe}。`);
          }
        }
      }
      if (!once && !controller.signal.aborted) await delay(1000, undefined, { signal: controller.signal }).catch(() => {});
    } while (!once && !controller.signal.aborted);
  } finally {
    process.removeListener("SIGINT", stop);
    process.removeListener("SIGTERM", stop);
    await pool.end();
  }
}
