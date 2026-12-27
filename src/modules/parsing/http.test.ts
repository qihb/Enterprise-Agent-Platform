import { beforeEach, describe, expect, it, vi } from "vitest";
const mocks = vi.hoisted(() => ({
  factory: vi.fn(),
  authFactory: vi.fn(),
  verifyToken: vi.fn(),
  enqueue: vi.fn(),
  status: vi.fn(),
  page: vi.fn(),
  block: vi.fn(),
}));
vi.mock("../../db/client", () => ({ parsingService: mocks.factory, authService: mocks.authFactory }));
const parsePath = "../../app/api/documents/[id]/parse/route";
const pagePath = "../../app/api/documents/[id]/pages/[page]/route";
const id = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const origin = "http://127.0.0.1:3000";
beforeEach(() => {
  vi.clearAllMocks();
  mocks.factory.mockResolvedValue(mocks);
  mocks.authFactory.mockResolvedValue({ verifyToken: mocks.verifyToken });
  mocks.verifyToken.mockResolvedValue({
    sessionId: "s1", userKey: "mock:demo-corp:emp-a", provider: "mock", tenantId: "demo-corp",
    externalUserId: "emp-a", displayName: "员工A", primaryDepartmentId: "dept-rd",
    departmentIds: ["dept-rd"], isPlatformAdmin: false, deptAdminScopes: [],
    managedDepartmentIds: [], delegatableDepartmentIds: [], canUpload: true,
  });
  mocks.enqueue.mockResolvedValue({ id, status: "queued" });
  mocks.status.mockResolvedValue(null);
  mocks.block.mockResolvedValue({ jobId: id, blockIndex: 1, locatorType: "page", locatorLabel: null, text: "Hello", extractionStatus: "text", textLength: 5 });
});
describe("解析与逐页正文接口", () => {
  it("跨站或没有 Origin 的写请求先拒绝，不连接服务", async () => {
    const { POST } = await import(parsePath);
    for (const headers of [new Headers(), new Headers({ origin: "https://evil.example" })]) {
      const response = await POST(new Request(`${origin}/api/documents/${id}/parse`, { method: "POST", headers }), { params: Promise.resolve({ id }) });
      expect(response.status).toBe(403);
    }
    expect(mocks.factory).not.toHaveBeenCalled();
  });
  it("触发解析返回持久化任务，响应禁止缓存", async () => {
    const { POST } = await import(parsePath);
    const response = await POST(new Request(`${origin}/api/documents/${id}/parse`, { method: "POST", headers: { origin } }), { params: Promise.resolve({ id }) });
    expect(response.status).toBe(202);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(await response.json()).toMatchObject({ job: { status: "queued" } });
    expect(mocks.enqueue).toHaveBeenCalledWith(id);
  });
  it("状态未解析返回 null，不伪造成功", async () => {
    const { GET } = await import(parsePath);
    const response = await GET(new Request(`${origin}/api/documents/${id}/parse`), { params: Promise.resolve({ id }) });
    expect(await response.json()).toEqual({ job: null });
  });
  it("非法页码在访问数据库前拒绝，合法页返回正文", async () => {
    const { GET } = await import(pagePath);
    for (const page of ["0", "5001", "1.2", "01", "abc"]) {
      const response = await GET(new Request(`${origin}/api/documents/${id}/pages/${page}`), { params: Promise.resolve({ id, page }) });
      expect(response.status).toBe(404);
    }
    expect(mocks.factory).not.toHaveBeenCalled();
    const response = await GET(new Request(`${origin}/api/documents/${id}/pages/1`), { params: Promise.resolve({ id, page: "1" }) });
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ page: { text: "Hello", blockIndex: 1 } });
  });
});
