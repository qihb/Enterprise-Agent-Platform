import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { authService } from "../../db/client";
import { SESSION_COOKIE } from "./session";
import type { ActorContext } from "./types";

export type SessionResolution =
  | { state: "authenticated"; actor: ActorContext }
  | { state: "anonymous" }
  | { state: "unconfigured" };

// 服务端读取 HttpOnly 会话 Cookie 并做数据库级校验。
// 身份服务无法初始化（本地未配置或数据库不可达）时返回 unconfigured，由调用方放行渲染，
// 避免运维尚未配置时被锁死在登录页。
export async function resolveSession(): Promise<SessionResolution> {
  const service = await authService().catch(() => null);
  if (!service) return { state: "unconfigured" };

  let token: string | null;
  try {
    token = (await cookies()).get(SESSION_COOKIE)?.value ?? null;
  } catch {
    token = null;
  }
  if (!token) return { state: "anonymous" };

  try {
    return { state: "authenticated", actor: await service.verifyToken(token) };
  } catch {
    return { state: "anonymous" };
  }
}

// 受保护页面门禁：未登录跳转登录页；身份服务不可用则返回 null，由页面自行展示配置引导。
export async function requireActor(): Promise<ActorContext | null> {
  const resolution = await resolveSession();
  if (resolution.state === "anonymous") redirect("/login");
  return resolution.state === "authenticated" ? resolution.actor : null;
}
