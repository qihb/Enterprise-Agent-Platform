import { describe, expect, it } from "vitest";
const modulePath = "./[...asset]/route";
describe("仅提供本地 PDF.js 白名单资源", () => {
  it("路径穿越和源码资源不允许访问", async () => {
    const { GET } = await import(modulePath);
    for (const asset of [["..", "package.json"], ["build", "pdf.mjs"], ["worker", "extra"]]) {
      const response = await GET(new Request("http://127.0.0.1:3000/api/pdf-assets/x"), { params: Promise.resolve({ asset }) });
      expect(response.status).toBe(404);
    }
  });
  it("同源 worker 返回正确 JavaScript MIME，跨站拒绝", async () => {
    const { GET } = await import(modulePath);
    const context = { params: Promise.resolve({ asset: ["worker"] }) };
    const response = await GET(new Request("http://127.0.0.1:3000/api/pdf-assets/worker"), context);
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toContain("javascript");
    const blocked = await GET(new Request("http://127.0.0.1:3000/api/pdf-assets/worker", { headers: { origin: "https://evil.example" } }), context);
    expect(blocked.status).toBe(403);
  });
});
