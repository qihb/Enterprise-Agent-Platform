import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import type { ExtractedBlock, LocatorType, ParseErrorCode, SourceType } from "./types";
import { MAX_BLOCKS } from "./types";
import { PARSER_VERSIONS } from "../../db/parsing-repository";

export type ParserResult = { blocks: ExtractedBlock[]; parserVersion: string; rssBytes: number };
export type ParseProgress = { page: number; total: number };
const LOCATORS: LocatorType[] = ["page", "heading", "paragraph", "line", "sheet"];
const fail = (code: ParseErrorCode, pages?: number) => Object.assign(new Error(code), { code, pages });

export async function runParser(
  bytes: Uint8Array,
  sourceType: SourceType,
  options: { timeoutMs?: number; signal?: AbortSignal; onProgress?: (progress: ParseProgress) => void } = {},
): Promise<ParserResult> {
  if (options.signal?.aborted) throw fail("worker_failed");
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath,
      ["--max-old-space-size=256", fileURLToPath(new URL("./runner.mjs", import.meta.url)), sourceType], {
        env: { PATH: process.env.PATH, NODE_ENV: "production" }, stdio: ["pipe", "pipe", "pipe"],
      });
    const chunks: Buffer[] = [];
    let total = 0;
    let failure: ParseErrorCode | undefined;
    const stop = (code: ParseErrorCode) => { failure = code; child.kill("SIGKILL"); };
    const abort = () => stop("worker_failed");
    options.signal?.addEventListener("abort", abort, { once: true });
    const timeout = setTimeout(() => stop("timeout"), options.timeoutMs ?? 60000);
    child.stdout.on("data", (chunk: Buffer) => {
      total += chunk.length;
      if (total > 32 * 1024 * 1024) stop("limit_exceeded");
      else chunks.push(chunk);
    });
    // stderr 只承载进度 NDJSON，逐行解析；坏行忽略，不影响最终结果。
    let progressBuffer = "";
    child.stderr.on("data", (chunk: Buffer) => {
      progressBuffer += chunk.toString("utf8");
      const lines = progressBuffer.split("\n");
      progressBuffer = lines.pop() ?? "";
      for (const line of lines) {
        if (!line) continue;
        try {
          const event = JSON.parse(line);
          if (typeof event?.page === "number" && typeof event?.total === "number") {
            options.onProgress?.({ page: event.page, total: event.total });
          }
        } catch { /* 忽略无法解析的进度行 */ }
      }
    });
    child.stdin.on("error", () => {});
    child.on("error", () => { failure = "worker_failed"; });
    child.on("close", () => {
      clearTimeout(timeout);
      options.signal?.removeEventListener("abort", abort);
      if (failure) { reject(fail(failure)); return; }
      try {
        const result = JSON.parse(Buffer.concat(chunks).toString("utf8"));
        if (["invalid_pdf", "password_required", "limit_exceeded", "worker_failed"].includes(result.error)) {
          // 超块数时子进程会带上实际块数，供上层展示「共 N 块，超过上限」。
          const pages = Number.isInteger(result.pages) && result.pages > 0 ? result.pages as number : undefined;
          reject(fail(result.error, pages)); return;
        }
        if (result.parserVersion !== PARSER_VERSIONS[sourceType] || !Array.isArray(result.blocks)
          || !result.blocks.length || result.blocks.length > MAX_BLOCKS
          || result.blocks.some((b: ExtractedBlock, i: number) => !LOCATORS.includes(b.locatorType)
            || b.blockIndex !== i + 1 || typeof b.text !== "string"
            || (b.locatorLabel !== null && typeof b.locatorLabel !== "string")
            || (b.locatorType === "heading" || b.locatorType === "sheet") !== (b.locatorLabel !== null)
            || b.extractionStatus !== (b.text ? "text" : "no_text"))
          || result.blocks.reduce((n: number, b: ExtractedBlock) => n + Buffer.byteLength(b.text), 0) > 5242880) throw new Error();
        resolve(result as ParserResult);
      } catch { reject(fail("worker_failed")); }
    });
    child.stdin.end(bytes);
  });
}
