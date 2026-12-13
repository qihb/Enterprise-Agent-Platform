import { extractPdf, PARSER_VERSION } from "../../adapters/parsing/pdfjs.mjs";

// This child receives PDF bytes only, never database credentials or encryption keys.
try {
  const chunks = [];
  let length = 0;
  for await (const chunk of process.stdin) {
    length += chunk.length;
    if (length > 104857600) throw Object.assign(new Error(), { code: "limit_exceeded" });
    chunks.push(chunk);
  }
  const pages = await extractPdf(Buffer.concat(chunks), {
    // 进度只走 stderr（NDJSON），stdout 保持单一结果 JSON 协议不变。
    onProgress: ({ pageNumber, totalPages }) => {
      process.stderr.write(JSON.stringify({ page: pageNumber, total: totalPages }) + "\n");
    },
  });
  process.stdout.write(JSON.stringify({ pages, parserVersion: PARSER_VERSION, rssBytes: process.resourceUsage().maxRSS * 1024 }));
} catch (error) {
  const allowed = ["invalid_pdf", "password_required", "limit_exceeded"];
  const code = allowed.includes(error?.code) ? error.code : "worker_failed";
  const pages = Number.isInteger(error?.pages) && error.pages > 0 ? error.pages : undefined;
  process.stdout.write(JSON.stringify({ error: code, pages }));
  process.exitCode = 1;
}
