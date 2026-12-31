import type { SourceType } from "../parsing/types";
import { DocumentError, errors, MAX_UPLOAD_BYTES } from "./errors";

// 每种格式各锁定一对「扩展名 + 规范 MIME」，任一不符即拒绝，避免伪装文件。
const FORMATS: { sourceType: SourceType; ext: RegExp; mime: string }[] = [
  { sourceType: "pdf", ext: /\.pdf$/i, mime: "application/pdf" },
  { sourceType: "docx", ext: /\.docx$/i, mime: "application/vnd.openxmlformats-officedocument.wordprocessingml.document" },
  { sourceType: "md", ext: /\.md$/i, mime: "text/markdown" },
  { sourceType: "txt", ext: /\.txt$/i, mime: "text/plain" },
  { sourceType: "xlsx", ext: /\.xlsx$/i, mime: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" },
];

export function authorize(request: Request, write: boolean) {
  const url = new URL(request.url);
  const host = request.headers.get("host") ?? url.host;
  // Next.js can construct an internal localhost URL; browser origin is checked against the allowlisted Host.
  const origin = `http://${host}`;
  if (!["127.0.0.1:3000", "localhost:3000", "[::1]:3000"].includes(host)
    || request.headers.get("sec-fetch-site") === "cross-site"
    || (request.headers.has("origin") && request.headers.get("origin") !== origin)
    || (write && request.headers.get("origin") !== origin)) {
    throw new DocumentError("forbidden");
  }
}

export function uploadName(request: Request): { name: string; sourceType: SourceType } {
  let name: string;
  try {
    name = decodeURIComponent(request.headers.get("x-file-name") ?? "").trim().normalize("NFC");
  } catch {
    throw new DocumentError("invalid_pdf");
  }
  const format = FORMATS.find((entry) => entry.ext.test(name));
  const declaredType = request.headers.get("content-type")?.split(";")[0].trim();
  if (!name || name.length > 200 || /[/\\\u0000-\u001f\u007f]/.test(name)
    || !format || declaredType !== format.mime) {
    throw new DocumentError("invalid_pdf");
  }
  const declared = request.headers.get("content-length");
  if (declared && (!/^\d+$/.test(declared) || Number(declared) > MAX_UPLOAD_BYTES)) {
    throw new DocumentError("too_large");
  }
  return { name, sourceType: format.sourceType };
}

export function json(value: unknown, status = 200) {
  return Response.json(value, {
    status,
    headers: { "cache-control": "no-store", "x-content-type-options": "nosniff" },
  });
}

export function failure(error: unknown) {
  const code = error instanceof DocumentError ? error.code : "database_failed";
  return json({ error: { code, message: errors[code][1] } }, errors[code][0]);
}
