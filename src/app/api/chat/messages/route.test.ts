import { describe, expect, it } from "vitest";
const modulePath = "./route";
const url = "http://127.0.0.1:3000/api/chat/messages";

describe("聊天记忆接口（无数据库配置）", () => {
  it("未配置时读取历史返回明确失败，不返回造假记忆", async () => {
    const { GET } = await import(modulePath);
    const response = await GET(new Request(url, { headers: { origin: "http://127.0.0.1:3000" } }));
    expect(response.status).toBe(503);
    expect(await response.json()).toMatchObject({ error: { code: "not_configured" } });
  });
  it("跨站读取在数据库访问之前被拒绝", async () => {
    const { GET } = await import(modulePath);
    const response = await GET(new Request(url, { headers: { origin: "https://evil.example" } }));
    expect(response.status).toBe(403);
  });
  it("清空会话缺少同源 Origin 时被拒绝", async () => {
    const { DELETE } = await import(modulePath);
    const response = await DELETE(new Request(url, { method: "DELETE" }));
    expect(response.status).toBe(403);
  });
  it("清空会话未配置时返回明确失败", async () => {
    const { DELETE } = await import(modulePath);
    const response = await DELETE(new Request(url, { method: "DELETE", headers: { origin: "http://127.0.0.1:3000" } }));
    expect(response.status).toBe(503);
    expect(await response.json()).toMatchObject({ error: { code: "not_configured" } });
  });
});
