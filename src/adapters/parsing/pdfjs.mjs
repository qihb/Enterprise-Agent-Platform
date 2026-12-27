import { getDocument, version } from "pdfjs-dist/legacy/build/pdf.mjs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";

export const PARSER_VERSION = `pdfjs-${version}/lines-v1`;
const root = dirname(createRequire(import.meta.url).resolve("pdfjs-dist/package.json"));

export async function extractPdf(bytes, { maxPages = 5000, maxTextBytes = 5 * 1024 * 1024, onProgress } = {}) {
  const loading = getDocument({
    data: new Uint8Array(bytes), useSystemFonts: false,
    standardFontDataUrl: `${pathToFileURL(join(root, "standard_fonts")).href}/`,
    cMapUrl: `${pathToFileURL(join(root, "cmaps")).href}/`, cMapPacked: true,
    disableFontFace: true, verbosity: 0,
  });
  try {
    const pdf = await loading.promise;
    if (pdf.numPages > maxPages) throw Object.assign(new Error("limit_exceeded"), { code: "limit_exceeded", pages: pdf.numPages });
    // 总页数在加载后即知，先报一次 0/总页数让进度立即可见。
    onProgress?.({ pageNumber: 0, totalPages: pdf.numPages });
    const pages = [];
    let total = 0;
    for (let pageNumber = 1; pageNumber <= pdf.numPages; pageNumber++) {
      const page = await pdf.getPage(pageNumber);
      const content = await page.getTextContent();
      let text = "";
      let previous;
      for (const item of content.items) {
        if (!("str" in item)) continue;
        if (previous && item.str && !text.endsWith("\n")) {
          const dy = Math.abs(item.transform[5] - previous.transform[5]);
          if (dy > Math.max(2, item.height * 0.5)) text += "\n";
          else if (item.transform[4] - (previous.transform[4] + previous.width) > Math.max(1, item.height * 0.2)
            && !text.endsWith(" ")) text += " ";
        }
        text += item.str;
        if (item.hasEOL && !text.endsWith("\n")) text += "\n";
        previous = item;
      }
      text = text.replace(/[ \t]+\n/g, "\n").trim();
      total += Buffer.byteLength(text, "utf8");
      if (total > maxTextBytes) throw Object.assign(new Error("limit_exceeded"), { code: "limit_exceeded" });
      pages.push({ blockIndex: pageNumber, locatorType: "page", locatorLabel: null, text, extractionStatus: text ? "text" : "no_text" });
      page.cleanup();
      onProgress?.({ pageNumber, totalPages: pdf.numPages });
    }
    return pages;
  } catch (error) {
    const code = error?.code === "limit_exceeded" ? "limit_exceeded"
      : error?.name === "PasswordException" ? "password_required" : "invalid_pdf";
    throw Object.assign(new Error(code), { code, pages: error?.pages });
  } finally {
    await loading.destroy();
  }
}
