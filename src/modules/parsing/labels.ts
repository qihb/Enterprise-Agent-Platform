import { MAX_BLOCKS, type Locator, type ParseErrorCode, type ParseStatus } from "./types";

// 失败原因：列表与预览共用的中文说明，一一对应 ParseErrorCode。
// pages 为解析时探测到的实际块数（仅超块数失败会带上）。
export function parseErrorReason(code: ParseErrorCode | null, pages = 0) {
  if (code === null) return null;
  if (code === "limit_exceeded" && pages > 0) return `共 ${pages} 页/块，超过 ${MAX_BLOCKS} 上限。`;
  return {
    invalid_pdf: "文件损坏或无法读取，请核对原文件。",
    password_required: "文件已加密，本轮不支持密码输入。",
    limit_exceeded: `超过解析限额：最多 ${MAX_BLOCKS} 块、正文总量 5 MiB。`,
    timeout: "解析超过 60 秒，可核对文件后重试。",
    worker_failed: "解析进程未完成，可重试。",
    storage_failed: "原文件读取失败，请检查本地存储。",
  }[code];
}

export function parseLabel(status: ParseStatus | null) {
  return status === null ? "尚未解析" : {
    queued: "等待解析", running: "解析中", succeeded: "解析完成",
    partial: "部分内容未提取到文本", no_text: "未提取到正文", failed: "解析失败", cancelled: "解析已取消",
  }[status];
}

// 定位文案（前后端共用）：标题块与工作表块展示标签文本，页块 / 段落块 / 行块按序号生成。
export function locatorText(locator: Pick<Locator, "blockIndex" | "locatorType" | "locatorLabel">): string {
  if ((locator.locatorType === "heading" || locator.locatorType === "sheet") && locator.locatorLabel) return locator.locatorLabel;
  if (locator.locatorType === "line") return `第 ${locator.blockIndex} 行`;
  return locator.locatorType === "page" ? `第 ${locator.blockIndex} 页` : `第 ${locator.blockIndex} 段`;
}

// DOCX / Markdown 无「页」概念，进度与出处统一按「节/段」表述；纯文本按「行」，Excel 按「表」；PDF 维持「页」。
export function unitLabel(sourceType: string | null | undefined): { one: string; count: string } {
  switch (sourceType) {
    case "docx": return { one: "节", count: "节/段" };
    case "md": return { one: "节", count: "节/段" };
    case "txt": return { one: "行", count: "行" };
    case "xlsx": return { one: "表", count: "工作表" };
    default: return { one: "页", count: "页" };
  }
}
