import { randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
const modulePath = "./route";
const id = randomUUID();
const request = (body: string, type = "application/json") => new Request(
  `http://127.0.0.1:3000/api/documents/${id}/external`,
  { method: "POST", headers: { origin: "http://127.0.0.1:3000", "content-type": type }, body },
);

describe("资料外发开关接口（无数据库配置）", () => {
  it("未配置时返回明确失败", async () => {
    const { POST } = await import(modulePath);
    const response = await POST(request(JSON.stringify({ externalAllowed: true })), { params: Promise.resolve({ id }) });
    expect(response.status).toBe(503);
    expect(await response.json()).toMatchObject({ error: { code: "not_configured" } });
  });
  it("非法文档编号返回不存在，不读取配置", async () => {
    const { POST } = await import(modulePath);
    const response = await POST(request(JSON.stringify({ externalAllowed: true })), { params: Promise.resolve({ id: "bad" }) });
    expect(response.status).toBe(404);
  });
  it("跨站请求被拒绝", async () => {
    const { POST } = await import(modulePath);
    const response = await POST(new Request(`http://127.0.0.1:3000/api/documents/${id}/external`, {
      method: "POST", headers: { origin: "https://evil.example", "content-type": "application/json" }, body: "{}",
    }), { params: Promise.resolve({ id }) });
    expect(response.status).toBe(403);
  });
  it("非法请求体在读取配置之前被拒绝", async () => {
    const { POST } = await import(modulePath);
    expect((await POST(request("bad", "text/plain"), { params: Promise.resolve({ id }) })).status).toBe(400);
  });
});
