import { DocumentError } from "../documents/errors";
import { ancestorChain, makeUserKey, type DepartmentNode, type DirectoryUser, type IdentityProvider, type UserStatus } from "./types";

export const MOCK_TENANT_ID = "demo-corp";

export const MOCK_DEPARTMENTS: readonly DepartmentNode[] = [
  { id: "dept-root", name: "集团总部", parentId: null },
  { id: "dept-rd", name: "研发部", parentId: "dept-root" },
  { id: "dept-rd-fe", name: "前端组", parentId: "dept-rd" },
  { id: "dept-fin", name: "财务部", parentId: "dept-root" },
];

type SeedAccount = {
  externalUserId: string;
  displayName: string;
  primaryDepartmentId: string;
  status: UserStatus;
};

const SEED_ACCOUNTS: readonly SeedAccount[] = [
  { externalUserId: "admin", displayName: "平台管理员", primaryDepartmentId: "dept-root", status: "active" },
  { externalUserId: "mgr-rd", displayName: "研发部管理员 M", primaryDepartmentId: "dept-rd", status: "active" },
  { externalUserId: "emp-a", displayName: "研发部员工 A", primaryDepartmentId: "dept-rd", status: "active" },
  { externalUserId: "emp-b", displayName: "前端组员工 B", primaryDepartmentId: "dept-rd-fe", status: "active" },
  { externalUserId: "emp-c", displayName: "财务部员工 C", primaryDepartmentId: "dept-fin", status: "active" },
];

type MockOrgState = {
  version: number;
  accounts: Map<string, SeedAccount>;
};

const globals = globalThis as typeof globalThis & { eapMockOrg?: MockOrgState };

function buildInitialState(): MockOrgState {
  const accounts = new Map<string, SeedAccount>();
  for (const item of SEED_ACCOUNTS) {
    accounts.set(makeUserKey("mock", MOCK_TENANT_ID, item.externalUserId), { ...item });
  }
  return { version: 1, accounts };
}

function state(): MockOrgState {
  if (!globals.eapMockOrg) globals.eapMockOrg = buildInitialState();
  return globals.eapMockOrg;
}

function toDirectoryUser(seed: SeedAccount): DirectoryUser {
  const userKey = makeUserKey("mock", MOCK_TENANT_ID, seed.externalUserId);
  return {
    provider: "mock",
    tenantId: MOCK_TENANT_ID,
    externalUserId: seed.externalUserId,
    userKey,
    displayName: seed.displayName,
    primaryDepartmentId: seed.primaryDepartmentId,
    departmentIds: ancestorChain(MOCK_DEPARTMENTS, seed.primaryDepartmentId),
    status: seed.status,
  };
}

export function resetMockOrg() {
  globals.eapMockOrg = buildInitialState();
}

export function mockUserKey(externalUserId: string) {
  return makeUserKey("mock", MOCK_TENANT_ID, externalUserId);
}

// 隔离测试源专用：模拟企业侧调岗或停用，不改动代码即可回归验证权限即时失效。
export function updateMockOrgMember(userKey: string, patch: { primaryDepartmentId?: string; status?: UserStatus }): DirectoryUser {
  const store = state();
  const current = store.accounts.get(userKey);
  if (!current) throw new DocumentError("not_found");
  if (patch.primaryDepartmentId !== undefined) {
    if (!MOCK_DEPARTMENTS.some((dept) => dept.id === patch.primaryDepartmentId)) {
      throw new DocumentError("invalid_request");
    }
    current.primaryDepartmentId = patch.primaryDepartmentId;
  }
  if (patch.status !== undefined) {
    if (patch.status !== "active" && patch.status !== "inactive") {
      throw new DocumentError("invalid_request");
    }
    current.status = patch.status;
  }
  store.version += 1;
  return toDirectoryUser(current);
}

export class MockIdentityProvider implements IdentityProvider {
  readonly name = "mock" as const;

  orgVersion() {
    return state().version;
  }

  async listDepartments(): Promise<DepartmentNode[]> {
    return MOCK_DEPARTMENTS.map((dept) => ({ ...dept }));
  }

  async listUsers(): Promise<DirectoryUser[]> {
    return [...state().accounts.values()].map(toDirectoryUser);
  }

  async verifyUser(userKey: string): Promise<DirectoryUser | null> {
    const account = state().accounts.get(userKey);
    return account ? toDirectoryUser(account) : null;
  }

  async authenticateMock(externalUserId: string): Promise<DirectoryUser> {
    const account = state().accounts.get(mockUserKey(externalUserId));
    if (!account || account.status !== "active") throw new DocumentError("unauthorized");
    return toDirectoryUser(account);
  }
}

export const MOCK_INITIAL_ROLES = [
  { userKey: mockUserKey("admin"), role: "platform_admin" as const, scopeDepartmentId: "", canDelegateUpload: false },
  { userKey: mockUserKey("mgr-rd"), role: "dept_admin" as const, scopeDepartmentId: "dept-rd", canDelegateUpload: false },
];

export const MOCK_INITIAL_UPLOADS = [
  { userKey: mockUserKey("emp-a"), canUpload: true },
  { userKey: mockUserKey("mgr-rd"), canUpload: true },
];
