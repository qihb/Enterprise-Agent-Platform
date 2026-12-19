import { authService } from "../../db/client";
import { DocumentError } from "../documents/errors";
import { readSessionCookie } from "./session";
import type { ActorContext } from "./types";

export async function requireActor(request: Request): Promise<ActorContext> {
  const auth = await authService();
  return auth.verifyToken(readSessionCookie(request));
}

export function jsonWithCookie(value: unknown, cookie: string, status = 200) {
  return Response.json(value, {
    status,
    headers: {
      "cache-control": "no-store",
      "x-content-type-options": "nosniff",
      "set-cookie": cookie,
    },
  });
}

export async function parseJsonBody<T>(request: Request): Promise<T> {
  if (request.headers.get("content-type")?.split(";")[0].trim() !== "application/json") {
    throw new DocumentError("invalid_request");
  }
  const body = await request.json().catch(() => null);
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    throw new DocumentError("invalid_request");
  }
  return body as T;
}
