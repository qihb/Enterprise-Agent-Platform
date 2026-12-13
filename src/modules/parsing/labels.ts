import type { ParseStatus } from "./types";

export function parseLabel(status: ParseStatus | null) {
  return status === null ? "尚未解析" : {
    queued: "等待解析", running: "解析中", succeeded: "解析完成",
    partial: "部分页面未提取到文本", no_text: "未提取到正文", failed: "解析失败", cancelled: "解析已取消",
  }[status];
}
