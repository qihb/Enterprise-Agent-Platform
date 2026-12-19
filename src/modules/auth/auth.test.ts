import { randomUUID } from "node:crypto";
import { beforeEach, describe, expect, it } from "vitest";
import { FeishuIdentityProvider } from "./feishu-provider";
import { MockIdentityProvider, mockUserKey, resetMockOrg, updateMockOrgMember } from "./mock-provider";
import type { AuthAuditEvent, AuthRepository } from "./repository";
import { AuthService } from "./service";
import type { AuthSessionRecord, DirectoryUser, PlatformRoleName, PlatformRoleRow, UploadPermissionRow } from "./types";

class MemoryAuthRepo implements AuthRepository {
  sessions = new Map<string, AuthSessionRecord>();
  roles: PlatformRoleRow[] = [];
  uploads = new Map<string, UploadPermissionRow>();
  audits: { eventType: AuthAuditEvent; actorId: string; documentId: string | null }[] = [];

  async createSession(input: { sessionHash: string; user: DirectoryUser; expiresAt: Date }): Promise<AuthSessionRecord> {
    const record: AuthSessionRecord = {
      id: randomUUID(),
      sessionHash: input.sessionHash,
      userKey: input.user.userKey,
      provider: input.user.provider,
      tenantId: input.user.tenantId,
      externalUserId: input.user.externalUserId,
      displayName: input.user.displayName,
      departmentIds: [...input.user.departmentIds],
      orgVerifiedAt: new Date().toISOString(),
      expiresAt: input.expiresAt.toISOString(),
      revokedAt: null,
    };
    this.sessions.set(record.sessionHash, record);
    return record;
  }

  async findActiveSession(sessionHash: string): Promise<AuthSessionRecord | null> {
    const record = this.sessions.get(sessionHash);
    if (!record || record.revokedAt || Date.parse(record.expiresAt) <= Date.now()) return null;
    return { ...record, departmentIds: [...record.departmentIds] };
  }

  async refreshSessionOrg(sessionId: string, displayName: string, departmentIds: string[]): Promise<void> {
    for (const record of this.sessions.values()) {
      if (record.id === sessionId) {
        record.displayName = displayName;
        record.departmentIds = [...departmentIds];
        record.orgVerifiedAt = new Date().toISOString();
      }
    }
  }

  async revokeSession(sessionId: string): Promise<void> {
    for (const record of this.sessions.values()) {
      if (record.id === sessionId) record.revokedAt = new Date().toISOString();
    }
  }

  async revokeUserSessions(userKey: string): Promise<void> {
    for (const record of this.sessions.values()) {
      if (record.userKey === userKey) record.revokedAt = new Date().toISOString();
    }
  }

  async listRolesForUser(userKey: string): Promise<PlatformRoleRow[]> {
    return this.roles.filter((row) => row.userKey === userKey);
  }

  async listAllRoles(): Promise<PlatformRoleRow[]> {
    return [...this.roles];
  }

  async upsertRole(input: { userKey: string; role: PlatformRoleName; scopeDepartmentId: string; canDelegateUpload: boolean; grantedBy: string }): Promise<void> {
    const idx = this.roles.findIndex((row) =>
      row.userKey === input.userKey && row.role === input.role && row.scopeDepartmentId === input.scopeDepartmentId);
    const next: PlatformRoleRow = { ...input, updatedAt: new Date().toISOString() };
    if (idx >= 0) this.roles[idx] = next;
    else this.roles.push(next);
  }

  async deleteDeptAdminRole(userKey: string, scopeDepartmentId: string): Promise<void> {
    this.roles = this.roles.filter((row) =>
      !(row.userKey === userKey && row.role === "dept_admin" && row.scopeDepartmentId === scopeDepartmentId));
  }

  async getUploadPermission(userKey: string): Promise<boolean> {
    return Boolean(this.uploads.get(userKey)?.canUpload);
  }

  async listAllUploadPermissions(): Promise<UploadPermissionRow[]> {
    return [...this.uploads.values()];
  }

  async setUploadPermission(input: { userKey: string; canUpload: boolean; grantedBy: string }): Promise<void> {
    this.uploads.set(input.userKey, { ...input, updatedAt: new Date().toISOString() });
  }

  async hasAnyPlatformRoles(): Promise<boolean> {
    return this.roles.length > 0;
  }

  async recordAudit(eventType: AuthAuditEvent, actorId: string, documentId: string | null = null): Promise<void> {
    this.audits.push({ eventType, actorId, documentId });
  }
}

describe("身份源、可撤销会话与分级上传权限", () => {
  let repo: MemoryAuthRepo;
  let service: AuthService;

  beforeEach(() => {
    resetMockOrg();
    repo = new MemoryAuthRepo();
    service = new AuthService(new MockIdentityProvider(), repo, {
      orgRefreshSeconds: 300,
      sessionTtlSeconds: 3600,
    });
  });

  it("隔离测试源支持登录、退出撤销、调岗即时变更部门及停用即时撤销会话", async () => {
    const loginB = await service.loginWithMock("emp-b");
    expect(loginB.actor.departmentIds).toEqual(["dept-rd-fe", "dept-rd", "dept-root"]);
    expect(loginB.actor.canUpload).toBe(false);

    // 模拟 B 调岗到财务部：旧部门立即从会话上下文移除
    updateMockOrgMember(mockUserKey("emp-b"), { primaryDepartmentId: "dept-fin" });
    const afterTransfer = await service.verifyToken(loginB.token);
    expect(afterTransfer.primaryDepartmentId).toBe("dept-fin");
    expect(afterTransfer.departmentIds).toEqual(["dept-fin", "dept-root"]);

    // 模拟 B 离职停用：已有会话立即撤销并拒绝访问
    updateMockOrgMember(mockUserKey("emp-b"), { status: "inactive" });
    await expect(service.verifyToken(loginB.token)).rejects.toMatchObject({ code: "unauthorized" });
    expect(repo.audits.some((a) => a.eventType === "auth.session_revoked")).toBe(true);

    // 主动退出后旧令牌不可再用
    const loginA = await service.loginWithMock("emp-a");
    await service.logout(loginA.token);
    await expect(service.verifyToken(loginA.token)).rejects.toMatchObject({ code: "unauthorized" });
  });

  it("上传权限默认关闭；平台管理员可统一配全员，下放给部门管理员后部门领导仅可配所辖部门含子部门下属", async () => {
    const admin = (await service.loginWithMock("admin")).actor;
    const mgrLogin = await service.loginWithMock("mgr-rd");
    let mgr = mgrLogin.actor;

    // 初始状态：研发部管理员 M 管辖 dept-rd 及子部门 dept-rd-fe，但尚未被平台管理员下放「分配上传权」
    expect(mgr.managedDepartmentIds).toEqual(["dept-rd", "dept-rd-fe"]);
    expect(mgr.delegatableDepartmentIds).toEqual([]);
    await expect(service.listManagedPermissions(mgr)).rejects.toMatchObject({ code: "permission_denied" });
    await expect(service.setUploadPermission(mgr, mockUserKey("emp-b"), true)).rejects.toMatchObject({ code: "permission_denied" });

    // 平台管理员把「可分配下属上传权限」授予 M
    await service.setDeptAdmin(admin, mockUserKey("mgr-rd"), {
      departmentId: "dept-rd",
      enabled: true,
      canDelegateUpload: true,
    });
    mgr = await service.verifyToken(mgrLogin.token);
    expect(mgr.delegatableDepartmentIds).toEqual(["dept-rd", "dept-rd-fe"]);

    // M 可以看到本部门及子部门成员，但看不到外部门的 C
    const managed = await service.listManagedPermissions(mgr);
    expect(managed.members.map((m) => m.externalUserId).sort()).toEqual(["emp-a", "emp-b", "mgr-rd"]);

    // M 可以给子部门下属 B 开通上传权限，但不能给外部门 C 开通，也不能任命其他部门管理员
    await service.setUploadPermission(mgr, mockUserKey("emp-b"), true);
    const empB = (await service.loginWithMock("emp-b")).actor;
    expect(empB.canUpload).toBe(true);
    await expect(service.setUploadPermission(mgr, mockUserKey("emp-c"), true)).rejects.toMatchObject({ code: "permission_denied" });
    await expect(service.setDeptAdmin(mgr, mockUserKey("emp-a"), { departmentId: "dept-rd", enabled: true }))
      .rejects.toMatchObject({ code: "permission_denied" });

    // 平台管理员可以跨部门统一给财务部 C 开通上传，也可以收回 M 的下放权限
    await service.setUploadPermission(admin, mockUserKey("emp-c"), true);
    expect((await service.loginWithMock("emp-c")).actor.canUpload).toBe(true);
    await service.setDeptAdmin(admin, mockUserKey("mgr-rd"), {
      departmentId: "dept-rd",
      enabled: true,
      canDelegateUpload: false,
    });
    const mgrRevoked = await service.verifyToken(mgrLogin.token);
    await expect(service.setUploadPermission(mgrRevoked, mockUserKey("emp-b"), false)).rejects.toMatchObject({ code: "permission_denied" });
  });

  it("飞书适配器可构造授权链接、换取身份并按在职状态与部门树校验（离职或接口失败默认拒绝）", async () => {
    const calls: string[] = [];
    let resigned = false;
    const fetcher = (async (input: string | URL) => {
      const url = String(input);
      calls.push(url);
      if (url.includes("/app_access_token/")) {
        return new Response(JSON.stringify({ code: 0, app_access_token: "app-tok" }));
      }
      if (url.includes("/tenant_access_token/")) {
        return new Response(JSON.stringify({ code: 0, tenant_access_token: "ten-tok" }));
      }
      if (url.includes("/oidc/access_token")) {
        return new Response(JSON.stringify({ code: 0, data: { access_token: "user-tok" } }));
      }
      if (url.includes("/authen/v1/user_info")) {
        return new Response(JSON.stringify({
          code: 0,
          data: { union_id: "on_u1", tenant_key: "t_personal", name: "测试飞书号" },
        }));
      }
      if (url.includes("/contact/v3/users/on_u1")) {
        return new Response(JSON.stringify({
          code: 0,
          data: {
            user: {
              name: "测试飞书号",
              department_ids: ["od_fe"],
              status: { is_activated: true, is_resigned: resigned, is_frozen: false },
            },
          },
        }));
      }
      if (url.includes("/contact/v3/departments")) {
        return new Response(JSON.stringify({
          code: 0,
          data: {
            items: [
              { open_department_id: "od_rd", name: "研发部", parent_department_id: "0" },
              { open_department_id: "od_fe", name: "前端组", parent_department_id: "od_rd" },
            ],
          },
        }));
      }
      return new Response("not found", { status: 404 });
    }) as typeof fetch;

    const feishu = new FeishuIdentityProvider({
      appId: "cli_app",
      appSecret: "sec_app",
      redirectUri: "http://127.0.0.1:3000/api/auth/callback",
      baseUrl: "https://open.feishu.cn",
    }, fetcher);

    expect(feishu.authorizeUrl("st_1")).toContain("app_id=cli_app");
    const feishuService = new AuthService(feishu, new MemoryAuthRepo(), {
      orgRefreshSeconds: 0,
      sessionTtlSeconds: 3600,
    });
    const login = await feishuService.loginWithFeishuCode("code_ok");
    expect(login.actor.userKey).toBe("feishu:t_personal:on_u1");
    expect(login.actor.departmentIds).toEqual(["od_fe", "od_rd", "0"]);
    // 个人测试团队首次登录自动成为首位平台管理员
    expect(login.actor.isPlatformAdmin).toBe(true);

    // 模拟在飞书侧离职：orgRefreshSeconds=0 下立即核验并撤销会话
    resigned = true;
    await expect(feishuService.verifyToken(login.token)).rejects.toMatchObject({ code: "unauthorized" });
    expect(calls.length).toBeGreaterThan(3);
  });
});
