import { createRequire } from "node:module";

// 这个子进程只收 DOCX 字节，不接触数据库凭据或加密密钥。
const mammoth = createRequire(import.meta.url)("mammoth");

export const PARSER_VERSION = "mammoth-1.13.1/blocks-v1";

const ENTITIES = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " " };

function decodeEntities(text) {
  return text.replace(/&(#x?[0-9a-fA-F]+|[a-zA-Z]+);/g, (match, name) => {
    if (name[0] === "#") {
      const code = name[1] === "x" || name[1] === "X" ? parseInt(name.slice(2), 16) : parseInt(name.slice(1), 10);
      return Number.isFinite(code) ? String.fromCodePoint(code) : match;
    }
    return ENTITIES[name] ?? match;
  });
}

// 块级标签：遇到即切块；td/th 特殊处理（同一行用制表符分隔单元格），故不列入。
const BLOCK_TAGS = new Set(["p", "li", "tr", "blockquote", "pre"]);

// 把 mammoth 产出的 HTML 拍平成「标题 / 段落」序列。
function htmlToItems(html) {
  const items = [];
  let current = null;
  const flush = () => {
    if (!current) return;
    const text = current.text.replace(/[ \t]+\n/g, "\n").replace(/\n{3,}/g, "\n\n").trim();
    if (text) items.push({ type: current.type, level: current.level, text });
    current = null;
  };
  const re = /<!--[\s\S]*?-->|<\/?[a-zA-Z][^>]*>|[^<]+/g;
  let token;
  while ((token = re.exec(html))) {
    const value = token[0];
    if (value.startsWith("<!--")) continue;
    if (value[0] === "<") {
      const nameMatch = /^<\/?([a-zA-Z0-9]+)/.exec(value);
      const name = (nameMatch?.[1] ?? "").toLowerCase();
      const closing = value[1] === "/";
      if (name === "br") { if (current) current.text += "\n"; continue; }
      const heading = /^h[1-6]$/.test(name);
      if (closing) {
        if (heading || BLOCK_TAGS.has(name)) flush();
        continue;
      }
      if (heading) { flush(); current = { type: "heading", level: Number(name[1]), text: "" }; continue; }
      if (name === "td" || name === "th") {
        if (!current) current = { type: "paragraph", level: 0, text: "" };
        else if (current.text && !current.text.endsWith("\n")) current.text += "\t";
        continue;
      }
      if (BLOCK_TAGS.has(name)) { flush(); current = { type: "paragraph", level: 0, text: "" }; continue; }
      continue; // 行内标签（strong/em/a/span 等）忽略，只取文本
    }
    const text = decodeEntities(value);
    if (!text) continue;
    if (!current) current = { type: "paragraph", level: 0, text: "" };
    current.text += text;
  }
  flush();
  return items;
}

// 按标题分节：块 = 一个标题及其下属段落；无标题的段落各自成块。
function groupBlocks(items) {
  const blocks = [];
  let section = null;
  const flushSection = () => { if (section) { blocks.push(section); section = null; } };
  for (const item of items) {
    if (item.type === "heading") {
      flushSection();
      section = { type: "heading", label: item.text, text: item.text };
    } else if (section) {
      section.text += "\n\n" + item.text;
    } else {
      blocks.push({ type: "paragraph", label: null, text: item.text });
    }
  }
  flushSection();
  return blocks;
}

export async function extractDocx(bytes, { maxBlocks = 5000, maxTextBytes = 5 * 1024 * 1024, onProgress } = {}) {
  let html;
  try {
    ({ value: html } = await mammoth.convertToHtml({ buffer: Buffer.from(bytes) }));
  } catch {
    // 坏文件 / 非 DOCX / 旧版 .doc 等一律按「无法读取」处理。
    throw Object.assign(new Error("invalid_pdf"), { code: "invalid_pdf" });
  }
  const blocks = groupBlocks(htmlToItems(html ?? ""));
  if (blocks.length > maxBlocks) {
    throw Object.assign(new Error("limit_exceeded"), { code: "limit_exceeded", pages: blocks.length });
  }
  onProgress?.({ pageNumber: 0, totalPages: blocks.length });
  const result = [];
  let total = 0;
  for (const block of blocks) {
    total += Buffer.byteLength(block.text, "utf8");
    if (total > maxTextBytes) throw Object.assign(new Error("limit_exceeded"), { code: "limit_exceeded" });
    result.push({
      blockIndex: result.length + 1,
      locatorType: block.type === "heading" ? "heading" : "paragraph",
      locatorLabel: block.label,
      text: block.text,
      extractionStatus: block.text ? "text" : "no_text",
    });
    onProgress?.({ pageNumber: result.length, totalPages: blocks.length });
  }
  // 全文无可提取正文时保留一个 no_text 块，与 PDF 的「空页」语义一致。
  if (!result.length) {
    result.push({ blockIndex: 1, locatorType: "paragraph", locatorLabel: null, text: "", extractionStatus: "no_text" });
  }
  return result;
}
