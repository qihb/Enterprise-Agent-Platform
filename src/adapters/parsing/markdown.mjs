// 这个子进程只收 Markdown 字节，不接触数据库凭据或加密密钥。
export const PARSER_VERSION = "markdown-native/blocks-v1";

// ATX 标题：行首 1–6 个 #，后接空白与标题文本，行尾多余的 # 视为装饰。
const ATX = /^(#{1,6})[ \t]+(.*?)[ \t]*#*[ \t]*$/;
// Setext 标题下划线：整行 = 或 -。
const SETEXT = /^(=+|-+)[ \t]*$/;
const FENCE = /^[ \t]*(```|~~~)/;

// 去掉 UTF-8 BOM 后按行切分；兼容 LF / CRLF / CR。
function toLines(text) {
  const clean = text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
  return clean.split(/\r\n|\r|\n/);
}

// 把 Markdown 文本拍平成「标题 / 段落」序列；围栏代码块内的内容按段落原样保留，不解析标题。
function toItems(text) {
  const lines = toLines(text);
  const items = [];
  let paragraph = [];
  let fence = null;
  const flushParagraph = () => {
    const joined = paragraph.join("\n").replace(/[ \t]+$/gm, "").trim();
    if (joined) items.push({ type: "paragraph", text: joined });
    paragraph = [];
  };
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const mark = FENCE.exec(line);
    if (fence !== null) {
      if (mark && mark[1] === fence) { fence = null; flushParagraph(); }
      else paragraph.push(line);
      continue;
    }
    if (mark) { flushParagraph(); fence = mark[1]; continue; }
    const atx = ATX.exec(line);
    if (atx) {
      const title = atx[2].trim();
      if (title) { flushParagraph(); items.push({ type: "heading", text: title }); }
      continue;
    }
    // Setext 标题：非空文本行 + 紧随其后的 = / - 下划线。
    const next = i + 1 < lines.length ? lines[i + 1] : "";
    if (line.trim() && !SETEXT.test(line) && SETEXT.test(next)) {
      flushParagraph();
      items.push({ type: "heading", text: line.trim() });
      i++;
      continue;
    }
    if (!line.trim()) { flushParagraph(); continue; }
    paragraph.push(line);
  }
  flushParagraph();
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

export async function extractMarkdown(bytes, { maxBlocks = 5000, maxTextBytes = 5 * 1024 * 1024, onProgress } = {}) {
  const blocks = groupBlocks(toItems(Buffer.from(bytes).toString("utf8")));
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
