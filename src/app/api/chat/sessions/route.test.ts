import { randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
const modulePath = "./route";
const idPath = "./[id]/route";
const listUrl = "http://127.0.0.1:3000/api/chat/sessions";
const oneUrl = (id: string) => `http://127.0.0.1:3000/api/chat/sessions/${id}`;

describe("历史会话接口（无数据库配置）", () => {
  it("未配置时读取会话列表返回明确失败，不返回造假会话", async () => {
    const { GET } = await import(modulePath);
    const response = await GET(new Request(listUrl, { headers: { origin: "http://127.0.0.1:3000" } }));
    expect(response.status).toBe(503);
    expect(await response.json()).toMatchObject({ error: { code: "not_configured" } });
  });
  it("跨站读取在数据库访问之前被拒绝", async () => {
    const { GET } = await import(modulePath);
    const response = await GET(new Request(listUrl, { headers: { origin: "https://evil.example" } }));
    expect(response.status).toBe(403);
  });
  it("新建会话缺少同源 Origin 时被拒绝", async () => {
    const { POST } = await import(modulePath);
    const response = await POST(new Request(listUrl, { method: "POST" }));
    expect(response.status).toBe(403);
  });
  it("新建会话未配置时返回明确失败", async () => {
    const { POST } = await import(modulePath);
    const response = await POST(new Request(listUrl, { method: "POST", headers: { origin: "http://127.0.0.1:3000" } }));
    expect(response.status).toBe(503);
    expect(await response.json()).toMatchObject({ error: { code: "not_configured" } });
  });
  it("删除会话缺少同源 Origin 时被拒绝", async () => {
    const { DELETE } = await import(idPath);
    const response = await DELETE(new Request(oneUrl(randomUUID()), { method: "DELETE" }),
      { params: Promise.resolve({ id: randomUUID() }) });
    expect(response.status).toBe(403);
  });
  it("删除会话非法编号按不存在处理", async () => {
    const { DELETE } = await import(idPath);
    const response = await DELETE(new Request(oneUrl("not-a-uuid"), { method: "DELETE", headers: { origin: "http://127.0.0.1:3000" } }),
      { params: Promise.resolve({ id: "not-a-uuid" }) });
    expect(response.status).toBe(404);
  });
});
