import { describe, expect, it } from "vitest";
const modulePath = "./route";
const request = (body: string, type = "application/json") => new Request("http://127.0.0.1:3000/api/query", {
  method: "POST", headers: { origin: "http://127.0.0.1:3000", "content-type": type }, body,
});

describe("跨资料库问答接口（无数据库配置）", () => {
  it("未配置时返回明确失败，不返回模拟答案", async () => {
    const { POST } = await import(modulePath);
    const response = await POST(request(JSON.stringify({ question: "苹果" })));
    expect(response.status).toBe(503);
    expect(await response.json()).toMatchObject({ error: { code: "not_configured" } });
  });
  it("跨站请求在数据库访问之前被拒绝", async () => {
    const { POST } = await import(modulePath);
    const response = await POST(new Request("http://127.0.0.1:3000/api/query", {
      method: "POST", headers: { origin: "https://evil.example", "content-type": "application/json" }, body: "{}",
    }));
    expect(response.status).toBe(403);
  });
  it("非 JSON 请求在读取配置之前被拒绝", async () => {
    const { POST } = await import(modulePath);
    expect((await POST(request("question=苹果", "text/plain"))).status).toBe(400);
  });
  it("缺少 question 字段时被拒绝", async () => {
    const { POST } = await import(modulePath);
    const response = await POST(request(JSON.stringify({ q: "苹果" })));
    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({ error: { code: "invalid_query" } });
  });
});
