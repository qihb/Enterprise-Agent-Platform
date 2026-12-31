import { createRequire } from "node:module";

// 这个子进程只收 Excel 字节，不接触数据库凭据或加密密钥。
const XLSX = createRequire(import.meta.url)("xlsx");

export const PARSER_VERSION = `xlsx-${XLSX.version}/blocks-v1`;

// 每块最多 500 行，表内用制表符分隔单元格、换行分隔行；超长表按行带切成多块并各自标注范围。
const ROWS_PER_BLOCK = 500;

// 取单元格可读文本：优先用格式化文本（数字/日期按显示样式），去掉内部换行以保持「一行一行」。
function cellText(cell) {
  if (!cell) return "";
  const value = cell.w ?? (cell.v === undefined || cell.v === null ? "" : String(cell.v));
  return String(value).replace(/\r?\n/g, " ").trim();
}

// 按实际有内容的单元格推算边界，避免被格式刷拉出的空范围拖垮性能。
function usedRange(sheet) {
  let minR = Infinity, minC = Infinity, maxR = -1, maxC = -1;
  for (const key of Object.keys(sheet)) {
    if (key.charCodeAt(0) === 33 /* "!" */) continue;
    const cell = XLSX.utils.decode_cell(key);
    if (cell.r < minR) minR = cell.r;
    if (cell.c < minC) minC = cell.c;
    if (cell.r > maxR) maxR = cell.r;
    if (cell.c > maxC) maxC = cell.c;
  }
  if (maxR < 0) return null;
  return { s: { r: minR, c: minC }, e: { r: maxR, c: maxC } };
}

export async function extractXlsx(bytes, { maxBlocks = 5000, maxTextBytes = 5 * 1024 * 1024, onProgress } = {}) {
  const buffer = Buffer.from(bytes);
  // 只接受 OOXML（zip）容器；否则 SheetJS 会把任意文本当 CSV/DSV 解析而非报错。
  if (buffer.length < 4 || buffer[0] !== 0x50 || buffer[1] !== 0x4b) {
    throw Object.assign(new Error("invalid_pdf"), { code: "invalid_pdf" });
  }
  let workbook;
  try {
    // cellFormula: false 不解析公式，只取缓存值；不读宏、不跟随外链。
    workbook = XLSX.read(buffer, {
      type: "buffer", cellFormula: false, cellHTML: false, cellNF: false, cellStyles: false,
      sheetStubs: false, bookVBA: false,
    });
  } catch {
    // 非 xlsx / 加密 / 损坏一律按「无法读取」处理。
    throw Object.assign(new Error("invalid_pdf"), { code: "invalid_pdf" });
  }
  const blocks = [];
  for (const name of workbook.SheetNames) {
    const sheet = workbook.Sheets[name];
    const range = sheet ? usedRange(sheet) : null;
    if (!range) continue;
    for (let rowStart = range.s.r; rowStart <= range.e.r; rowStart += ROWS_PER_BLOCK) {
      const rowEnd = Math.min(rowStart + ROWS_PER_BLOCK - 1, range.e.r);
      const lines = [];
      for (let r = rowStart; r <= rowEnd; r++) {
        const cells = [];
        for (let c = range.s.c; c <= range.e.c; c++) cells.push(cellText(sheet[XLSX.utils.encode_cell({ r, c })]));
        while (cells.length && cells[cells.length - 1] === "") cells.pop();
        const line = cells.join("\t");
        if (line) lines.push(line);
      }
      const text = lines.join("\n");
      // 整带无内容则跳过，避免稀疏表产生大量空块。
      if (!text) continue;
      const label = `${name}!${XLSX.utils.encode_range({ s: { r: rowStart, c: range.s.c }, e: { r: rowEnd, c: range.e.c } })}`;
      blocks.push({ label, text });
    }
  }
  if (blocks.length > maxBlocks) {
    throw Object.assign(new Error("limit_exceeded"), { code: "limit_exceeded", pages: blocks.length });
  }
  onProgress?.({ pageNumber: 0, totalPages: Math.max(blocks.length, 1) });
  const result = [];
  let total = 0;
  for (const block of blocks) {
    total += Buffer.byteLength(block.text, "utf8");
    if (total > maxTextBytes) throw Object.assign(new Error("limit_exceeded"), { code: "limit_exceeded" });
    result.push({
      blockIndex: result.length + 1,
      locatorType: "sheet",
      locatorLabel: block.label,
      text: block.text,
      extractionStatus: "text",
    });
    onProgress?.({ pageNumber: result.length, totalPages: blocks.length });
  }
  // 空工作簿或无内容工作表：保留一个带标签的 no_text 块。
  if (!result.length) {
    result.push({ blockIndex: 1, locatorType: "sheet", locatorLabel: "工作表", text: "", extractionStatus: "no_text" });
  }
  return result;
}
