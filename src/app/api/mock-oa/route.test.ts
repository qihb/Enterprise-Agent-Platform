import { beforeAll, describe, expect, it } from "vitest";
import { SdkMcpCaller, type McpCallOutcome } from "../../../adapters/mcp/client";
import { IDENTITY_HEADER, signIdentityCredential } from "../../../modules/business/identity";
import { mockUserKey } from "../../../modules/auth/mock-provider";
import type { ActorContext } from "../../../modules/auth/types";

// 模拟 OA 报销服务：以真实 MCP 客户端直连应用内只读路由，覆盖「本人 / 代审 / 无权 / 不存在 / 凭证非法」。
// 可见性完全由源端按员工身份判断，平台不代其过滤。

const KEY = "a".repeat(64);
const ENDPOINT = "http://127.0.0.1:3000/api/mock-oa";

const actorFor = (externalUserId: string): ActorContext => ({
  sessionId: "s-1",
  userKey: mockUserKey(externalUserId),
  provider: "mock",
  tenantId: "demo-corp",
  externalUserId,
  displayName: externalUserId,
  primaryDepartmentId: "dept-rd",
  departmentIds: ["dept-rd", "dept-root"],
  isPlatformAdmin: false,
  deptAdminScopes: [],
  managedDepartmentIds: [],
  delegatableDepartmentIds: [],
  canUpload: false,
});

let post: (request: Request) => Promise<Response>;

beforeAll(async () => {
  process.env.MCP_IDENTITY_SIGNING_KEY = KEY;
  ({ POST: post } = await import("../../../app/api/mock-oa/route"));
});

const claim = async (externalUserId: string | null, claimNo: string): Promise<McpCallOutcome> => {
  const identity = externalUserId ? signIdentityCredential(actorFor(externalUserId), KEY) : "invalid.token";
  const fetchMock = ((requestInput: RequestInfo | URL, init?: RequestInit) =>
    post(new Request(requestInput as string, init))) as typeof globalThis.fetch;
  return new SdkMcpCaller({ fetch: fetchMock, connectTimeoutMs: 3000 }).call({
    endpoint: ENDPOINT, operation: "expense_claim_get", args: { claimNo }, identity, identityHeader: IDENTITY_HEADER, timeoutMs: 3000,
  });
};

const fieldsOf = (outcome: McpCallOutcome): Record<string, unknown> => {
  expect(outcome.status).toBe("ok");
  return (outcome as { data: { fields: Record<string, unknown> } }).data.fields;
};

describe("模拟 OA 报销服务", () => {
  it("本人可见自己的报销单", async () => {
    const outcome = await claim("emp-a", "BX-2001");
    expect(fieldsOf(outcome)).toMatchObject({ claimNo: "BX-2001", view: "本人", applicant: "研发部员工 A" });
  });

  it("审批人可见自己代审的报销单", async () => {
    const outcome = await claim("mgr-rd", "BX-2001");
    expect(fieldsOf(outcome)).toMatchObject({ claimNo: "BX-2001", view: "代审", approver: "研发部管理员 M" });
  });

  it("非本人也非审批人返回无权", async () => {
    const outcome = await claim("emp-c", "BX-2001");
    expect(outcome).toEqual({ status: "ok", data: { status: "denied" } });
  });

  it("单号不存在返回未找到", async () => {
    const outcome = await claim("emp-a", "BX-9999");
    expect(outcome).toEqual({ status: "ok", data: { status: "not_found" } });
  });

  it("凭证非法一律视为无权", async () => {
    const outcome = await claim(null, "BX-2001");
    expect(outcome).toEqual({ status: "ok", data: { status: "denied" } });
  });
});
