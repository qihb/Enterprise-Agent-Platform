import { describe, expect, it, vi } from "vitest";
import type { ActorContext } from "../auth/types";
import type { McpCallInput, McpCaller, McpCallOutcome } from "../../adapters/mcp/client";
import type { BusinessRepository, GrantSubject, OperationWrite, StoredCredential } from "./repository";
import { BusinessService, businessTooling } from "./service";
import { CredentialCrypto } from "./credentials";
import { IDENTITY_HEADER, verifyIdentityCredential } from "./identity";
import {
  NO_VISIBLE_RECORD_TEXT,
  type BusinessGrantRecord,
  type BusinessServiceRecord,
  type ServiceStatus,
  type UsableOperation,
} from "./types";

// 服务层口径：管理员侧仅平台管理员可登记 / 启停 / 授权；员工侧一律以本人身份取数，
// 结果按契约裁剪，远端「无权 / 不存在」统一收敛为「未查到可展示记录」。

const SECRET = "a".repeat(64);

const actor = (over: Partial<ActorContext> = {}): ActorContext => ({
  sessionId: "s-1",
  userKey: "mock:demo-corp:emp-a",
  provider: "mock",
  tenantId: "demo-corp",
  externalUserId: "emp-a",
  displayName: "研发部员工 A",
  primaryDepartmentId: "dept-rd",
  departmentIds: ["dept-rd", "dept-root"],
  isPlatformAdmin: false,
  deptAdminScopes: [],
  managedDepartmentIds: [],
  delegatableDepartmentIds: [],
  canUpload: true,
  ...over,
});

const admin = actor({ userKey: "mock:demo-corp:admin", displayName: "平台管理员", isPlatformAdmin: true });

const operation = (over: Partial<UsableOperation> = {}): UsableOperation => ({
  serviceId: "svc-1",
  serviceName: "报销服务",
  endpoint: "http://127.0.0.1:3000/api/business",
  operationName: "expense_claim_get",
  description: "查询报销单",
  allowedParameters: ["claimNo"],
  requiredParameters: ["claimNo"],
  displayFields: ["claimNo", "amount"],
  externalAllowed: false,
  timeoutMs: 1000,
  ...over,
});

const serviceRecord = (over: Partial<BusinessServiceRecord> = {}): BusinessServiceRecord => ({
  id: "svc-1",
  name: "报销服务",
  endpoint: "http://127.0.0.1:3000/api/business",
  transport: "streamable_http",
  status: "enabled",
  registeredBy: admin.userKey,
  createdAt: "2026-12-31T00:00:00.000Z",
  updatedAt: "2026-12-31T00:00:00.000Z",
  credentialHint: null,
  operations: [{
    id: "op-1",
    serviceId: "svc-1",
    operationName: "expense_claim_get",
    description: "查询报销单",
    allowedParameters: ["claimNo"],
    requiredParameters: ["claimNo"],
    displayFields: ["claimNo", "amount"],
    externalAllowed: false,
    timeoutMs: 1000,
    readOnly: true,
  }],
  ...over,
});

class FakeRepo implements BusinessRepository {
  audits: { event: string; actorId: string; metrics: Record<string, unknown> | null }[] = [];
  created: { name: string; endpoint: string; registeredBy: string; operations: OperationWrite[]; credential: StoredCredential | null } | null = null;
  updated: { id: string; status: ServiceStatus; credential?: StoredCredential | null } | null = null;
  grant: { serviceId: string; subject: GrantSubject; canUse: boolean } | null = null;
  current: BusinessServiceRecord | null = serviceRecord();
  usable: UsableOperation[] = [];
  usableIds: string[] = [];
  credentialCipher: Buffer | null = null;

  async listServices() { return this.current ? [this.current] : []; }
  async findService() { return this.current; }
  async createService(input: { name: string; endpoint: string; registeredBy: string; operations: OperationWrite[]; credential: StoredCredential | null }) {
    this.created = input;
    return serviceRecord({ id: "svc-new", name: input.name, status: "disabled" });
  }
  async updateService(input: { id: string; status: ServiceStatus; credential?: StoredCredential | null }) {
    this.updated = { id: input.id, status: input.status, credential: input.credential };
    return serviceRecord({ status: input.status });
  }
  async findCredential() { return this.credentialCipher; }
  async setGrant(input: { serviceId: string; subject: GrantSubject; canUse: boolean }) { this.grant = input; }
  async listGrants(): Promise<BusinessGrantRecord[]> { return []; }
  async listAllGrants(): Promise<BusinessGrantRecord[]> { return []; }
  async usableOperations() { return this.usable; }
  async usableServiceIds() { return this.usableIds; }
  async recordAudit(event: string, actorId: string, metrics: Record<string, unknown> | null) {
    this.audits.push({ event, actorId, metrics });
  }
}

const caller = (outcome: McpCallOutcome): McpCaller => ({ call: vi.fn(async () => outcome) });
const service = (repo: FakeRepo, mcp: McpCaller, key = SECRET, credentialKey = "") =>
  new BusinessService(repo, mcp, key, credentialKey);

describe("业务服务管理侧", () => {
  it("非平台管理员一律无权", async () => {
    const repo = new FakeRepo();
    await expect(service(repo, caller({ status: "ok", data: {} })).listServices(actor()))
      .rejects.toMatchObject({ code: "permission_denied" });
  });

  it("登记：归一化契约、落库默认停用并记审计", async () => {
    const repo = new FakeRepo();
    const created = await service(repo, caller({ status: "ok", data: {} })).registerService(admin, {
      name: "  报销服务 ", endpoint: "http://127.0.0.1:3000/api/business",
      operations: [{ operationName: "expense_claim_get", allowedParameters: ["claimNo"], requiredParameters: ["claimNo"] }],
    });
    expect(created.status).toBe("disabled");
    expect(repo.created?.name).toBe("报销服务");
    expect(repo.audits.map((item) => item.event)).toEqual(["business.service_registered"]);
  });

  it("停用服务记 business.service_disabled", async () => {
    const repo = new FakeRepo();
    await service(repo, caller({ status: "ok", data: {} })).updateService(admin, "svc-1", { status: "disabled" });
    expect(repo.updated).toEqual({ id: "svc-1", status: "disabled" });
    expect(repo.audits.at(-1)?.event).toBe("business.service_disabled");
  });

  it("更新为启用记 business.service_updated", async () => {
    const repo = new FakeRepo();
    repo.current = serviceRecord({ status: "disabled" });
    await service(repo, caller({ status: "ok", data: {} })).updateService(admin, "svc-1", { status: "enabled" });
    expect(repo.audits.at(-1)?.event).toBe("business.service_updated");
  });

  it("授权主体类型非法即拒绝", async () => {
    const repo = new FakeRepo();
    await expect(service(repo, caller({ status: "ok", data: {} }))
      .setGrant(admin, "svc-1", { subjectType: "team" as unknown as "user", subjectId: "x" }, true))
      .rejects.toMatchObject({ code: "invalid_request" });
  });
});

describe("员工侧可用操作", () => {
  it("未配置签名密钥时整体为空，服务不进模型上下文", async () => {
    const repo = new FakeRepo();
    repo.usable = [operation()];
    const empty = await service(repo, caller({ status: "ok", data: {} }), "").usableOperations(actor());
    expect(empty).toEqual([]);
  });

  it("已配置时按本人身份返回可用操作", async () => {
    const repo = new FakeRepo();
    repo.usable = [operation()];
    repo.usableIds = ["svc-1"];
    const svc = service(repo, caller({ status: "ok", data: {} }));
    expect(await svc.usableOperations(actor())).toHaveLength(1);
    expect(await svc.usableServiceIds(actor())).toEqual(["svc-1"]);
  });
});

describe("一次只读取数", () => {
  it("缺必填参数先追问，不触达远端", async () => {
    const mcp = caller({ status: "ok", data: {} });
    const result = await service(new FakeRepo(), mcp).query(actor(), operation(), {});
    expect(result).toMatchObject({ status: "need_clarify", missingParameters: ["claimNo"], fields: {}, externalized: false });
    expect(mcp.call).not.toHaveBeenCalled();
  });

  it("仅把白名单参数与一次性身份凭证发给远端", async () => {
    let captured: McpCallInput | undefined;
    const mcp: McpCaller = { call: async (input) => { captured = input; return { status: "ok", data: { status: "ok", fields: {} } }; } };
    await service(new FakeRepo(), mcp).query(actor(), operation(), { claimNo: "BX-1", evil: "drop" });
    expect(captured!.args).toEqual({ claimNo: "BX-1" });
    expect(captured!.identityHeader).toBe(IDENTITY_HEADER);
    expect(verifyIdentityCredential(captured!.identity, SECRET)?.sub).toBe(actor().userKey);
  });

  it("成功时只保留契约允许展示的字段，externalized 随契约", async () => {
    const mcp = caller({ status: "ok", data: { status: "ok", fields: { claimNo: "BX-1", amount: 1280.5, secret: "不该出现" } } });
    const result = await service(new FakeRepo(), mcp).query(actor(), operation({ externalAllowed: true }), { claimNo: "BX-1" });
    expect(result.status).toBe("ok");
    expect(result.fields).toEqual({ claimNo: "BX-1", amount: 1280.5 });
    expect(result.externalized).toBe(true);
  });

  it("远端「无权 / 不存在」统一收敛为未查到", async () => {
    for (const status of ["denied", "not_found"]) {
      const result = await service(new FakeRepo(), caller({ status: "ok", data: { status } })).query(actor(), operation(), { claimNo: "BX-1" });
      expect(result).toMatchObject({ status: "not_found", fields: {}, externalized: false });
    }
  });

  it("远端返回未知状态收敛为错误", async () => {
    const result = await service(new FakeRepo(), caller({ status: "ok", data: { status: "weird" } })).query(actor(), operation(), { claimNo: "BX-1" });
    expect(result.status).toBe("error");
  });

  it("传输失败也收敛为错误，不抛异常", async () => {
    const result = await service(new FakeRepo(), caller({ status: "error", code: "timeout" })).query(actor(), operation(), { claimNo: "BX-1" });
    expect(result).toMatchObject({ status: "error", fields: {}, externalized: false });
  });

  it("模拟 OA 服务标记为合成数据", async () => {
    const result = await service(new FakeRepo(), caller({ status: "ok", data: { status: "ok", fields: {} } }))
      .query(actor(), operation({ endpoint: "http://127.0.0.1:3000/api/mock-oa" }), { claimNo: "BX-1" });
    expect(result.synthetic).toBe(true);
  });

  it("审计只落服务标识 / 操作 / 结果码 / 耗时", async () => {
    const repo = new FakeRepo();
    await service(repo, caller({ status: "ok", data: { status: "ok", fields: { claimNo: "BX-1", amount: 1 } } }))
      .query(actor(), operation(), { claimNo: "BX-1" });
    const audit = repo.audits.at(-1)!;
    expect(audit.event).toBe("business.queried");
    expect(Object.keys(audit.metrics!).sort()).toEqual(["durationMs", "operation", "resultCode", "serviceId"]);
  });
});

describe("服务访问凭证", () => {
  const credentialKey = "b".repeat(64);

  it("登记时加密存储凭证，只回显末 4 位提示，明文不落库", async () => {
    const repo = new FakeRepo();
    await service(repo, caller({ status: "ok", data: {} }), SECRET, credentialKey).registerService(admin, {
      name: "Apifox 接口文档", endpoint: "https://api.apifox.com/mcp",
      operations: [{ operationName: "list_apis" }],
      credential: { scheme: "bearer", token: "afxp-secret-token-1234" },
    });
    expect(repo.created?.credential?.hint).toBe("Bearer ****1234");
    expect(repo.created?.credential?.cipher).toBeInstanceOf(Buffer);
    expect(repo.created?.credential?.cipher.toString("utf8")).not.toContain("afxp-secret-token");
  });

  it("不含凭证登记时凭证列落空", async () => {
    const repo = new FakeRepo();
    await service(repo, caller({ status: "ok", data: {} }), SECRET, credentialKey).registerService(admin, {
      name: "模拟 OA", endpoint: "http://127.0.0.1:3000/api/mock-oa",
      operations: [{ operationName: "oa_expense_query" }],
      credential: { scheme: "none" },
    });
    expect(repo.created?.credential).toBeNull();
  });

  it("未配置加密密钥时拒绝落凭证", async () => {
    const repo = new FakeRepo();
    await expect(service(repo, caller({ status: "ok", data: {} })).registerService(admin, {
      name: "Apifox 接口文档", endpoint: "https://api.apifox.com/mcp",
      operations: [{ operationName: "list_apis" }],
      credential: { scheme: "bearer", token: "afxp-token" },
    })).rejects.toMatchObject({ code: "not_configured" });
  });

  it("更新时缺省保持不变，none 清除", async () => {
    const repo = new FakeRepo();
    const svc = service(repo, caller({ status: "ok", data: {} }), SECRET, credentialKey);
    await svc.updateService(admin, "svc-1", { status: "enabled" });
    expect(repo.updated?.credential).toBeUndefined();
    await svc.updateService(admin, "svc-1", { credential: { scheme: "none" } });
    expect(repo.updated?.credential).toBeNull();
  });

  it("取数时解密凭证，随请求头带给远端", async () => {
    const repo = new FakeRepo();
    repo.credentialCipher = new CredentialCrypto(credentialKey).encrypt("afxp-token-9999");
    let captured: McpCallInput | undefined;
    const mcp: McpCaller = { call: async (input) => { captured = input; return { status: "ok", data: { status: "ok", fields: {} } }; } };
    await service(repo, mcp, SECRET, credentialKey).query(actor(), operation(), { claimNo: "BX-1" });
    expect(captured!.headers).toEqual({ authorization: "Bearer afxp-token-9999" });
  });

  it("无凭证的服务不额外带请求头", async () => {
    let captured: McpCallInput | undefined;
    const mcp: McpCaller = { call: async (input) => { captured = input; return { status: "ok", data: { status: "ok", fields: {} } }; } };
    await service(new FakeRepo(), mcp, SECRET).query(actor(), operation(), { claimNo: "BX-1" });
    expect(captured!.headers).toEqual({});
  });

  it("解密失败（密钥不符）时收敛为错误且不外发", async () => {
    const repo = new FakeRepo();
    repo.credentialCipher = new CredentialCrypto("c".repeat(64)).encrypt("afxp-token");
    let called = false;
    const mcp: McpCaller = { call: async () => { called = true; return { status: "ok", data: { status: "ok", fields: {} } }; } };
    const result = await service(repo, mcp, SECRET, credentialKey).query(actor(), operation(), { claimNo: "BX-1" });
    expect(result).toMatchObject({ status: "error", fields: {}, externalized: false });
    expect(called).toBe(false);
  });

  it("服务已配凭证但加密密钥缺失时收敛为错误", async () => {
    const repo = new FakeRepo();
    repo.credentialCipher = Buffer.alloc(40);
    const result = await service(repo, caller({ status: "ok", data: {} }), SECRET).query(actor(), operation(), { claimNo: "BX-1" });
    expect(result).toMatchObject({ status: "error", fields: {}, externalized: false });
  });
});

describe("只读工具装配", () => {
  it("同名操作加后缀避免冲突，描述带服务名", () => {
    const svc = service(new FakeRepo(), caller({ status: "ok", data: {} }));
    const tooling = businessTooling(svc, actor(), [operation(), operation({ serviceId: "svc-2", serviceName: "合同服务" })]);
    expect(tooling.tools.map((tool) => tool.name)).toEqual(["expense_claim_get", "expense_claim_get_2"]);
    expect(tooling.tools[0]!.description).toContain("报销服务");
    expect(tooling.tools[0]!.parameters).toMatchObject({ required: ["claimNo"], additionalProperties: false });
  });

  it("未获准外发的操作只回提示，明细不进模型上下文", async () => {
    const svc = service(new FakeRepo(), caller({ status: "ok", data: { status: "ok", fields: { claimNo: "BX-1" } } }));
    const tooling = businessTooling(svc, actor(), [operation({ externalAllowed: false })]);
    const text = await tooling.tools[0]!.run({ claimNo: "BX-1" });
    expect(text).toContain("未获准外发");
    expect(text).not.toContain("BX-1");
    expect(tooling.results()).toHaveLength(1);
  });

  it("获准外发时把结构化字段交给模型", async () => {
    const svc = service(new FakeRepo(), caller({ status: "ok", data: { status: "ok", fields: { claimNo: "BX-1", amount: 10 } } }));
    const tooling = businessTooling(svc, actor(), [operation({ externalAllowed: true })]);
    const text = await tooling.tools[0]!.run({ claimNo: "BX-1" });
    expect(text).toContain("BX-1");
    expect(text).toContain("10");
  });

  it("未查到、缺参、错误分别给出不同提示", async () => {
    const notFound = businessTooling(service(new FakeRepo(), caller({ status: "ok", data: { status: "denied" } })), actor(), [operation()]);
    expect(await notFound.tools[0]!.run({ claimNo: "BX-1" })).toBe(NO_VISIBLE_RECORD_TEXT);
    const needClarify = businessTooling(service(new FakeRepo(), caller({ status: "ok", data: {} })), actor(), [operation()]);
    expect(await needClarify.tools[0]!.run({})).toContain("claimNo");
    const errored = businessTooling(service(new FakeRepo(), caller({ status: "error", code: "unreachable" })), actor(), [operation()]);
    expect(await errored.tools[0]!.run({ claimNo: "BX-1" })).toContain("暂时不可用");
  });
});
