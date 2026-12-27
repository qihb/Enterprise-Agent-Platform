import { setTimeout as delay } from "node:timers/promises";
import { createRequire } from "node:module";
import { readConfig } from "../../db/config";
import { PgDocuments, type SqlPool } from "../../db/repository";
import { PgParsing } from "../../db/parsing-repository";
import { LocalStorage } from "../../adapters/storage/local";
import { PgQa } from "../../db/qa-repository";
import { ChunkCrypto } from "../qa/crypto";
import { embeddingProvider } from "../qa/embedding";
import { indexDocument } from "../qa/indexing";
import { classifyDocument } from "../documents/taxonomy";
import { documentView } from "../documents/types";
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
    const qa = new PgQa(pool);
    const chunkCrypto = new ChunkCrypto(config.encryptionKey);
    const embedder = embeddingProvider(config.embedding);
    console.log("解析后台已启动；并发 1，等待已授权任务。");
    do {
      const claim = await repository.claim();
      if (claim) {
        try {
          // Verify authorization again around file I/O; the final transaction checks once more.
          const record = await documents.find(claim.documentId);
          if (!record) continue;
          const bytes = await storage.read(claim.storageKey);
          if (!await documents.find(claim.documentId)) continue;
          let lastProgress = 0;
          const result = await runParser(bytes, claim.sourceType, { signal: controller.signal, onProgress: ({ page, total }) => {
            const now = Date.now();
            // 起点（0）与终点（满块）必写，中途最多每秒一次，避免刷库。
            if (page !== 0 && page !== total && now - lastProgress < 1000) return;
            lastProgress = now;
            void repository.progress(claim, page, total).catch(() => {});
          } });
          const published = await repository.publish(claim, result.blocks, crypto);
          // 索引与解析解耦：正文已落库即算成功，索引失败仅降级，不把已完成的任务改写为失败。
          if (published) {
            // 解析后按文件名自动打标；人工已修正过（非空）则不覆盖，类型推断失败也不影响解析结果。
            if (documentView(record).documentType === null) {
              const type = classifyDocument(record.filename);
              if (type) await documents.setDocumentType(claim.documentId, type).catch(() => {});
            }
            try {
              await indexDocument(qa, chunkCrypto, embedder, { documentId: claim.documentId, jobId: claim.id,
                blocks: result.blocks.map((block) => ({ blockIndex: block.blockIndex, text: block.text })) });
            } catch {
              console.error("分块索引未完成，逐块正文已保留。");
            }
          }
          console.log(`解析任务${published ? "完成" : "已停用或过期"}；峰值 RSS ${Math.round(result.rssBytes / 1048576)} MiB。`);
        } catch (error) {
          // An uncertain commit is reconciled by durable task state, never overwritten with failure.
          if (error instanceof DocumentError && error.code === "save_uncertain") {
            console.error("解析提交结果待确认，将依据持久化任务恢复。");
          } else {
            const code = (error as { code?: string }).code;
            const pages = (error as { pages?: number }).pages;
            const allowed = ["invalid_pdf", "password_required", "limit_exceeded", "timeout"];
            const safe: ParseErrorCode = allowed.includes(code ?? "") ? code as ParseErrorCode
              : error instanceof DocumentError && ["storage_failed", "not_found"].includes(error.code) ? "storage_failed" : "worker_failed";
            // 超块数时把探测到的实际块数一并落库，供列表/预览展示「共 N 块，超过上限」。
            await repository.fail(claim, safe, pages);
            // 归类后的 code 供展示，同时保留真实错误，避免像「超页数」被误记为 storage_failed。
            console.error(`解析任务未完成：${safe}。`, error);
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
