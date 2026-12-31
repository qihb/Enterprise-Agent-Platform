// This child receives document bytes only, never database credentials or encryption keys.
// 按格式惰性加载解析器：只 import 当前格式所需的引擎，互不加载。
const PARSERS = {
  pdf: ["../../adapters/parsing/pdfjs.mjs", "extractPdf"],
  docx: ["../../adapters/parsing/mammoth.mjs", "extractDocx"],
  md: ["../../adapters/parsing/markdown.mjs", "extractMarkdown"],
  txt: ["../../adapters/parsing/text.mjs", "extractText"],
  xlsx: ["../../adapters/parsing/xlsx.mjs", "extractXlsx"],
};
const entry = PARSERS[process.argv[2]];
try {
  if (!entry) throw Object.assign(new Error(), { code: "worker_failed" });
  const chunks = [];
  let length = 0;
  for await (const chunk of process.stdin) {
    length += chunk.length;
    if (length > 104857600) throw Object.assign(new Error(), { code: "limit_exceeded" });
    chunks.push(chunk);
  }
  const parser = await import(entry[0]);
  const extract = parser[entry[1]];
  const blocks = await extract(Buffer.concat(chunks), {
    // 进度只走 stderr（NDJSON），stdout 保持单一结果 JSON 协议不变。
    onProgress: ({ pageNumber, totalPages }) => {
      process.stderr.write(JSON.stringify({ page: pageNumber, total: totalPages }) + "\n");
    },
  });
  process.stdout.write(JSON.stringify({ blocks, parserVersion: parser.PARSER_VERSION, rssBytes: process.resourceUsage().maxRSS * 1024 }));
} catch (error) {
  const allowed = ["invalid_pdf", "password_required", "limit_exceeded"];
  const code = allowed.includes(error?.code) ? error.code : "worker_failed";
  const pages = Number.isInteger(error?.pages) && error.pages > 0 ? error.pages : undefined;
  process.stdout.write(JSON.stringify({ error: code, pages }));
  process.exitCode = 1;
}
