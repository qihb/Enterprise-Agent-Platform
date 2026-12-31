// 这个子进程只收纯文本字节，不接触数据库凭据或加密密钥。
export const PARSER_VERSION = "text-native/lines-v1";

// 纯文本按物理行定位：块序号即文件行号，空行保留为 no_text 块以确保「第 N 行」与原文一致。
export async function extractText(bytes, { maxBlocks = 5000, maxTextBytes = 5 * 1024 * 1024, onProgress } = {}) {
  const raw = Buffer.from(bytes).toString("utf8");
  const clean = raw.charCodeAt(0) === 0xfeff ? raw.slice(1) : raw;
  const lines = clean.split(/\r\n|\r|\n/);
  // 文件以换行结尾时去掉末尾的空元素，避免多出一个不存在的行号。
  if (lines.length && lines[lines.length - 1] === "") lines.pop();
  if (lines.length > maxBlocks) {
    throw Object.assign(new Error("limit_exceeded"), { code: "limit_exceeded", pages: lines.length });
  }
  onProgress?.({ pageNumber: 0, totalPages: lines.length });
  const result = [];
  let total = 0;
  for (const line of lines) {
    // 仅含空白的行按空行处理，避免生成只含空白的检索分块。
    const text = line.trim() ? line : "";
    total += Buffer.byteLength(text, "utf8");
    if (total > maxTextBytes) throw Object.assign(new Error("limit_exceeded"), { code: "limit_exceeded" });
    result.push({
      blockIndex: result.length + 1,
      locatorType: "line",
      locatorLabel: null,
      text,
      extractionStatus: text ? "text" : "no_text",
    });
    onProgress?.({ pageNumber: result.length, totalPages: lines.length });
  }
  // 空文件保留一个 no_text 块，保证至少有一个可定位块。
  if (!result.length) {
    result.push({ blockIndex: 1, locatorType: "line", locatorLabel: null, text: "", extractionStatus: "no_text" });
  }
  return result;
}
