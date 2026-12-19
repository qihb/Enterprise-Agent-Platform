import { DocumentError } from "../documents/errors";
import { FeishuIdentityProvider } from "./feishu-provider";
import { MOCK_INITIAL_ROLES, MOCK_INITIAL_UPLOADS, MockIdentityProvider } from "./mock-provider";
import type { AuthRepository } from "./repository";
import { createRawToken, hashToken } from "./session";
import {
  expandSubtree,
  type ActorContext,
  type DepartmentNode,
  type DeptAdminScope,
  type DirectoryUser,
  type IdentityProvider,
} from "./types";

export type AuthServiceOptions = {
  orgRefreshSeconds: number;
  sessionTtlSeconds: number;
  bootstrapAdminKey?: string;
};

export type ManagedMemberView = {
  userKey: string;
  externalUserId: string;
  displayName: string;
  primaryDepartmentId: string;
  primaryDepartmentName: string;
  status: "active" | "inactive";
  canUpload: boolean;
  isPlatformAdmin: boolean;
  deptAdminScopes: DeptAdminScope[];
};

export class AuthService {
  constructor(
    private readonly provider: IdentityProvider,
    private readonly repo: AuthRepository,
    private readonly options: AuthServiceOptions,
  ) {}

  get providerName() {
    return this.provider.name;
  }

  private async ensureBootstrap() {
    if (await this.repo.hasAnyPlatformRoles()) return;
    if (this.provider.name === "mock") {
      for (const item of MOCK_INITIAL_ROLES) {
        await this.repo.upsertRole({ ...item, grantedBy: "system:bootstrap" });
      }
      for (const item of MOCK_INITIAL_UPLOADS) {
        await this.repo.setUploadPermission({ ...item, grantedBy: "system:bootstrap" });
      }
      return;
    }
    const adminKey = this.options.bootstrapAdminKey?.trim();
    if (adminKey) {
      await this.repo.upsertRole({
        userKey: adminKey,
        role: "platform_admin",
        scopeDepartmentId: "",
        canDelegateUpload: false,
        grantedBy: "system:bootstrap",
      });
    }
  }

  async listMockAccounts(): Promise<{ departments: DepartmentNode[]; users: DirectoryUser[] }> {
    if (!(this.provider instanceof MockIdentityProvider)) throw new DocumentError("forbidden");
    await this.ensureBootstrap();
    return {
      departments: await this.provider.listDepartments(),
      users: await this.provider.listUsers(),
    };
  }

  async loginWithMock(externalUserId: string): Promise<{ token: string; actor: ActorContext }> {
    if (!(this.provider instanceof MockIdentityProvider)) throw new DocumentError("forbidden");
    await this.ensureBootstrap();
    const user = await this.provider.authenticateMock(externalUserId);
    return this.issueSession(user);
  }

  feishuAuthorizeUrl(state: string): string {
    if (!(this.provider instanceof FeishuIdentityProvider)) throw new DocumentError("not_configured");
    return this.provider.authorizeUrl(state);
  }

  async loginWithFeishuCode(code: string): Promise<{ token: string; actor: ActorContext }> {
    if (!(this.provider instanceof FeishuIdentityProvider)) throw new DocumentError("not_configured");
    await this.ensureBootstrap();
    const user = await this.provider.exchangeCode(code);
    if (user.status !== "active") throw new DocumentError("unauthorized");
    // 若个人测试团队尚未配置任何平台管理员，允许首位登录者成为平台管理员，避免首次接入死锁。
    if (!await this.repo.hasAnyPlatformRoles()) {
      await this.repo.upsertRole({
        userKey: user.userKey,
        role: "platform_admin",
        scopeDepartmentId: "",
        canDelegateUpload: false,
        grantedBy: "system:first-login",
      });
    }
    return this.issueSession(user);
  }

  private async issueSession(user: DirectoryUser): Promise<{ token: string; actor: ActorContext }> {
    const token = createRawToken();
    const expiresAt = new Date(Date.now() + this.options.sessionTtlSeconds * 1000);
    const session = await this.repo.createSession({
      sessionHash: hashToken(token),
      user,
      expiresAt,
    });
    await this.repo.recordAudit("auth.login", user.userKey, null, { provider: user.provider });
    const actor = await this.buildActorContext(session.id, user);
    return { token, actor };
  }

  async verifyToken(rawToken: string | null): Promise<ActorContext> {
    if (!rawToken) throw new DocumentError("unauthorized");
    const session = await this.repo.findActiveSession(hashToken(rawToken));
    if (!session || session.provider !== this.provider.name) throw new DocumentError("unauthorized");

    const verifiedAtMs = Date.parse(session.orgVerifiedAt);
    const stale = !Number.isFinite(verifiedAtMs)
      || (Date.now() - verifiedAtMs) >= this.options.orgRefreshSeconds * 1000;
    // 隔离测试源无外部网络开销，每次请求实时复核，确保模拟调岗/停用立即生效；外部源按刷新窗口复核，核验失败默认拒绝。
    const shouldVerify = this.provider.name === "mock" || stale;

    let currentUser: DirectoryUser = {
      provider: session.provider,
      tenantId: session.tenantId,
      externalUserId: session.externalUserId,
      userKey: session.userKey,
      displayName: session.displayName,
      primaryDepartmentId: session.departmentIds[0] ?? "",
      departmentIds: session.departmentIds,
      status: "active",
    };

    if (shouldVerify) {
      let verified: DirectoryUser | null = null;
      try {
        verified = await this.provider.verifyUser(session.userKey);
      } catch {
        verified = null;
      }
      if (!verified || verified.status !== "active") {
        await this.repo.revokeSession(session.id);
        await this.repo.recordAudit("auth.session_revoked", session.userKey, null, { reason: "inactive_or_unverified" });
        throw new DocumentError("unauthorized");
      }
      const changed = verified.displayName !== session.displayName
        || verified.departmentIds.join(",") !== session.departmentIds.join(",");
      if (changed || stale) {
        await this.repo.refreshSessionOrg(session.id, verified.displayName, verified.departmentIds);
      }
      currentUser = verified;
    }

    return this.buildActorContext(session.id, currentUser);
  }

  async logout(rawToken: string | null): Promise<void> {
    if (!rawToken) return;
    const session = await this.repo.findActiveSession(hashToken(rawToken));
    if (!session) return;
    await this.repo.revokeSession(session.id);
    await this.repo.recordAudit("auth.logout", session.userKey);
  }

  async revokeUser(userKey: string): Promise<void> {
    await this.repo.revokeUserSessions(userKey);
    await this.repo.recordAudit("auth.session_revoked", userKey, null, { reason: "org_status_changed" });
  }

  private async buildActorContext(sessionId: string, user: DirectoryUser): Promise<ActorContext> {
    const [departments, roles, canUpload] = await Promise.all([
      this.provider.listDepartments().catch(() => [] as DepartmentNode[]),
      this.repo.listRolesForUser(user.userKey),
      this.repo.getUploadPermission(user.userKey),
    ]);
    const isPlatformAdmin = roles.some((role) => role.role === "platform_admin");
    const deptAdminScopes: DeptAdminScope[] = roles
      .filter((role) => role.role === "dept_admin")
      .map((role) => ({ departmentId: role.scopeDepartmentId, canDelegateUpload: role.canDelegateUpload }));
    const managedDepartmentIds = expandSubtree(departments, deptAdminScopes.map((scope) => scope.departmentId));
    const delegatableDepartmentIds = expandSubtree(
      departments,
      deptAdminScopes.filter((scope) => scope.canDelegateUpload).map((scope) => scope.departmentId),
    );
    return {
      sessionId,
      userKey: user.userKey,
      provider: user.provider,
      tenantId: user.tenantId,
      externalUserId: user.externalUserId,
      displayName: user.displayName,
      primaryDepartmentId: user.primaryDepartmentId,
      departmentIds: user.departmentIds,
      isPlatformAdmin,
      deptAdminScopes,
      managedDepartmentIds,
      delegatableDepartmentIds,
      canUpload,
    };
  }

  // 分级权限视图：平台管理员看全员及部门管理员配置；获下放权限的部门管理员仅看所辖部门（含子部门）下属。
  async listManagedPermissions(actor: ActorContext): Promise<{
    departments: DepartmentNode[];
    members: ManagedMemberView[];
  }> {
    if (!actor.isPlatformAdmin && actor.delegatableDepartmentIds.length === 0) {
      await this.repo.recordAudit("security.denied", actor.userKey, null, { action: "permissions.list" });
      throw new DocumentError("permission_denied");
    }
    const [departments, users, roles, uploads] = await Promise.all([
      this.provider.listDepartments(),
      this.provider.listUsers(),
      this.repo.listAllRoles(),
      this.repo.listAllUploadPermissions(),
    ]);
    const deptNames = new Map(departments.map((dept) => [dept.id, dept.name]));
    const uploadMap = new Map(uploads.map((item) => [item.userKey, item.canUpload]));
    const rolesByUser = new Map<string, { isPlatformAdmin: boolean; deptAdminScopes: DeptAdminScope[] }>();
    for (const row of roles) {
      const entry = rolesByUser.get(row.userKey) ?? { isPlatformAdmin: false, deptAdminScopes: [] };
      if (row.role === "platform_admin") entry.isPlatformAdmin = true;
      else entry.deptAdminScopes.push({ departmentId: row.scopeDepartmentId, canDelegateUpload: row.canDelegateUpload });
      rolesByUser.set(row.userKey, entry);
    }

    const visibleUsers = actor.isPlatformAdmin
      ? users
      : users.filter((user) => actor.delegatableDepartmentIds.includes(user.primaryDepartmentId));

    const members: ManagedMemberView[] = visibleUsers.map((user) => {
      const roleEntry = rolesByUser.get(user.userKey) ?? { isPlatformAdmin: false, deptAdminScopes: [] };
      return {
        userKey: user.userKey,
        externalUserId: user.externalUserId,
        displayName: user.displayName,
        primaryDepartmentId: user.primaryDepartmentId,
        primaryDepartmentName: deptNames.get(user.primaryDepartmentId) ?? user.primaryDepartmentId,
        status: user.status,
        canUpload: Boolean(uploadMap.get(user.userKey)),
        isPlatformAdmin: roleEntry.isPlatformAdmin,
        deptAdminScopes: actor.isPlatformAdmin ? roleEntry.deptAdminScopes : [],
      };
    });
    return { departments, members };
  }

  async setUploadPermission(actor: ActorContext, targetUserKey: string, canUpload: boolean): Promise<void> {
    const target = await this.provider.verifyUser(targetUserKey);
    if (!target) throw new DocumentError("not_found");
    const allowed = actor.isPlatformAdmin
      || actor.delegatableDepartmentIds.includes(target.primaryDepartmentId);
    if (!allowed) {
      await this.repo.recordAudit("security.denied", actor.userKey, null, { action: "upload_permission.update" });
      throw new DocumentError("permission_denied");
    }
    await this.repo.setUploadPermission({ userKey: target.userKey, canUpload, grantedBy: actor.userKey });
    await this.repo.recordAudit("permission.upload_updated", actor.userKey, null, { canUpload });
  }

  async setDeptAdmin(
    actor: ActorContext,
    targetUserKey: string,
    input: { departmentId: string; enabled: boolean; canDelegateUpload?: boolean },
  ): Promise<void> {
    if (!actor.isPlatformAdmin) {
      await this.repo.recordAudit("security.denied", actor.userKey, null, { action: "dept_admin.update" });
      throw new DocumentError("permission_denied");
    }
    const [target, departments] = await Promise.all([
      this.provider.verifyUser(targetUserKey),
      this.provider.listDepartments(),
    ]);
    if (!target) throw new DocumentError("not_found");
    if (!departments.some((dept) => dept.id === input.departmentId)) {
      throw new DocumentError("invalid_request");
    }
    if (input.enabled) {
      await this.repo.upsertRole({
        userKey: target.userKey,
        role: "dept_admin",
        scopeDepartmentId: input.departmentId,
        canDelegateUpload: Boolean(input.canDelegateUpload),
        grantedBy: actor.userKey,
      });
    } else {
      await this.repo.deleteDeptAdminRole(target.userKey, input.departmentId);
    }
    await this.repo.recordAudit("permission.role_updated", actor.userKey, null, {
      departmentId: input.departmentId,
      enabled: input.enabled,
      canDelegateUpload: Boolean(input.canDelegateUpload),
    });
  }
}
