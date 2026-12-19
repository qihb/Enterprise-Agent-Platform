export type AuthProviderName = "mock" | "feishu";
export type PlatformRoleName = "platform_admin" | "dept_admin";
export type UserStatus = "active" | "inactive";

export type DepartmentNode = {
  id: string;
  name: string;
  parentId: string | null;
};

export type DirectoryUser = {
  provider: AuthProviderName;
  tenantId: string;
  externalUserId: string;
  userKey: string;
  displayName: string;
  primaryDepartmentId: string;
  departmentIds: string[];
  status: UserStatus;
};

export type DeptAdminScope = {
  departmentId: string;
  canDelegateUpload: boolean;
};

export type PlatformRoleRow = {
  userKey: string;
  role: PlatformRoleName;
  scopeDepartmentId: string;
  canDelegateUpload: boolean;
  grantedBy: string;
  updatedAt: string;
};

export type UploadPermissionRow = {
  userKey: string;
  canUpload: boolean;
  grantedBy: string;
  updatedAt: string;
};

export type AuthSessionRecord = {
  id: string;
  sessionHash: string;
  userKey: string;
  provider: AuthProviderName;
  tenantId: string;
  externalUserId: string;
  displayName: string;
  departmentIds: string[];
  orgVerifiedAt: string;
  expiresAt: string;
  revokedAt: string | null;
};

export type ActorContext = {
  sessionId: string;
  userKey: string;
  provider: AuthProviderName;
  tenantId: string;
  externalUserId: string;
  displayName: string;
  primaryDepartmentId: string;
  departmentIds: string[];
  isPlatformAdmin: boolean;
  deptAdminScopes: DeptAdminScope[];
  // 部门管理员所管辖的全部部门 ID（按飞书部门树展开，含所辖部门及其所有子部门）。
  managedDepartmentIds: string[];
  // 仅包含平台管理员已勾选「可分配下属上传权限」的所辖部门（含子部门）。
  delegatableDepartmentIds: string[];
  canUpload: boolean;
};

export interface IdentityProvider {
  readonly name: AuthProviderName;
  listDepartments(): Promise<DepartmentNode[]>;
  listUsers(): Promise<DirectoryUser[]>;
  verifyUser(userKey: string): Promise<DirectoryUser | null>;
  // 返回组织目录版本（隔离测试源用于即时感知调岗/停用；外部源默认返回 0，按刷新窗口复核）。
  orgVersion?(): number;
}

export function makeUserKey(provider: AuthProviderName, tenantId: string, externalUserId: string) {
  return `${provider}:${tenantId}:${externalUserId}`;
}

export function ancestorChain(departments: readonly DepartmentNode[], primaryDepartmentId: string): string[] {
  const byId = new Map(departments.map((department) => [department.id, department]));
  const chain: string[] = [];
  const seen = new Set<string>();
  let current: string | null = primaryDepartmentId;
  while (current && !seen.has(current)) {
    seen.add(current);
    chain.push(current);
    current = byId.get(current)?.parentId ?? null;
  }
  return chain;
}

// 按部门树向下展开子部门，确保「所辖部门含子部门」口径在飞书和测试目录上完全一致。
export function expandSubtree(departments: readonly DepartmentNode[], rootIds: readonly string[]): string[] {
  const children = new Map<string, string[]>();
  for (const dept of departments) {
    if (!dept.parentId) continue;
    const list = children.get(dept.parentId) ?? [];
    list.push(dept.id);
    children.set(dept.parentId, list);
  }
  const result = new Set<string>();
  const queue = [...rootIds];
  while (queue.length) {
    const id = queue.shift()!;
    if (result.has(id)) continue;
    result.add(id);
    for (const child of children.get(id) ?? []) queue.push(child);
  }
  return [...result];
}
