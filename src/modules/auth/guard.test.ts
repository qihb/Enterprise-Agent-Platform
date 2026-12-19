import { describe, expect, it, vi, beforeEach } from "vitest";
import type { ActorContext } from "./types";

const mocks = vi.hoisted(() => ({
  cookiesGet: vi.fn(),
  redirectMock: vi.fn(),
  authServiceMock: vi.fn(),
}));

vi.mock("next/headers", () => ({ cookies: async () => ({ get: mocks.cookiesGet }) }));
vi.mock("next/navigation", () => ({ redirect: (url: string) => mocks.redirectMock(url) }));
vi.mock("../../db/client", () => ({ authService: () => mocks.authServiceMock() }));

import { requireActor, resolveSession } from "./guard";

const actor = { userKey: "mock:tenant:u1", displayName: "测试用户" } as unknown as ActorContext;

beforeEach(() => {
  mocks.cookiesGet.mockReset();
  mocks.redirectMock.mockReset();
  mocks.authServiceMock.mockReset();
  // 真实 redirect 通过抛出控制流中断渲染。
  mocks.redirectMock.mockImplementation((url: string) => {
    throw new Error(`NEXT_REDIRECT:${url}`);
  });
});

describe("页面会话门禁", () => {
  it("无会话 Cookie 时判定为未登录并跳转登录页", async () => {
    mocks.authServiceMock.mockResolvedValue({ verifyToken: vi.fn() });
    mocks.cookiesGet.mockReturnValue(undefined);

    await expect(resolveSession()).resolves.toEqual({ state: "anonymous" });
    await expect(requireActor()).rejects.toThrow("NEXT_REDIRECT:/login");
  });

  it("有效会话返回当前身份", async () => {
    mocks.authServiceMock.mockResolvedValue({ verifyToken: vi.fn().mockResolvedValue(actor) });
    mocks.cookiesGet.mockReturnValue({ name: "eap_session", value: "token" });

    await expect(resolveSession()).resolves.toEqual({ state: "authenticated", actor });
    await expect(requireActor()).resolves.toBe(actor);
  });

  it("会话失效（过期或已撤销）时视为未登录", async () => {
    mocks.authServiceMock.mockResolvedValue({ verifyToken: vi.fn().mockRejectedValue(new Error("unauthorized")) });
    mocks.cookiesGet.mockReturnValue({ name: "eap_session", value: "stale" });

    await expect(resolveSession()).resolves.toEqual({ state: "anonymous" });
    await expect(requireActor()).rejects.toThrow("NEXT_REDIRECT:/login");
  });

  it("身份服务不可用（未配置）时放行页面渲染", async () => {
    mocks.authServiceMock.mockRejectedValue(new Error("not_configured"));
    mocks.cookiesGet.mockReturnValue(undefined);

    await expect(resolveSession()).resolves.toEqual({ state: "unconfigured" });
    await expect(requireActor()).resolves.toBeNull();
  });
});
