import type { ParseErrorCode, ParseStatus } from "./types";

// 失败原因：列表与预览共用的中文说明，一一对应 ParseErrorCode。
// pages 为解析时探测到的实际页数（仅超页数失败会带上）。
export function parseErrorReason(code: ParseErrorCode | null, pages = 0) {
  if (code === null) return null;
  if (code === "limit_exceeded" && pages > 200) return `共 ${pages} 页，超过 200 页上限。`;
  return {
    invalid_pdf: "PDF 损坏或无法读取，请核对原文件。",
    password_required: "PDF 需要密码，本轮不支持密码输入。",
    limit_exceeded: "超过解析限额：最多 200 页、正文总量 5 MiB。",
    timeout: "解析超过 60 秒，可核对文件后重试。",
    worker_failed: "解析进程未完成，可重试。",
    storage_failed: "原文件读取失败，请检查本地存储。",
  }[code];
}

export function parseLabel(status: ParseStatus | null) {
  return status === null ? "尚未解析" : {
    queued: "等待解析", running: "解析中", succeeded: "解析完成",
    partial: "部分页面未提取到文本", no_text: "未提取到正文", failed: "解析失败", cancelled: "解析已取消",
  }[status];
}
