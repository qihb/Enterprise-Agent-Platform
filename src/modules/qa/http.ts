import { DocumentError } from "../documents/errors";

// 问答请求体：仅接受 JSON 与 question 字符串；长度与内容由服务层统一校验。
export async function questionFrom(request: Request): Promise<string> {
  if (request.headers.get("content-type")?.split(";")[0].trim() !== "application/json") {
    throw new DocumentError("invalid_query");
  }
  const body = await request.json().catch(() => null) as { question?: unknown } | null;
  if (!body || typeof body.question !== "string") throw new DocumentError("invalid_query");
  return body.question;
}
