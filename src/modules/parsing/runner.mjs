import { extractPdf, PARSER_VERSION } from "../../adapters/parsing/pdfjs.mjs";

// This child receives PDF bytes only, never database credentials or encryption keys.
try {
  const chunks = [];
  let length = 0;
  for await (const chunk of process.stdin) {
    length += chunk.length;
    if (length > 10485760) throw Object.assign(new Error(), { code: "limit_exceeded" });
    chunks.push(chunk);
  }
  const pages = await extractPdf(Buffer.concat(chunks));
  process.stdout.write(JSON.stringify({ pages, parserVersion: PARSER_VERSION, rssBytes: process.resourceUsage().maxRSS * 1024 }));
} catch (error) {
  const allowed = ["invalid_pdf", "password_required", "limit_exceeded"];
  process.stdout.write(JSON.stringify({ error: allowed.includes(error?.code) ? error.code : "worker_failed" }));
  process.exitCode = 1;
}
