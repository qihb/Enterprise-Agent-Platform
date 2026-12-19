import { DocumentError } from "../documents/errors";
import { ancestorChain, makeUserKey, type DepartmentNode, type DirectoryUser, type IdentityProvider } from "./types";

export type FeishuProviderConfig = {
  appId: string;
  appSecret: string;
  redirectUri: string;
  baseUrl: string;
};

type FetchLike = typeof fetch;

type FeishuEnvelope<T> = { code?: number; msg?: string; data?: T; tenant_access_token?: string; app_access_token?: string };

export class FeishuIdentityProvider implements IdentityProvider {
  readonly name = "feishu" as const;

  constructor(
    private readonly config: FeishuProviderConfig,
    private readonly fetcher: FetchLike = fetch,
  ) {}

  authorizeUrl(state: string): string {
    const params = new URLSearchParams({
      app_id: this.config.appId,
      redirect_uri: this.config.redirectUri,
      response_type: "code",
      state,
    });
    return `${this.config.baseUrl}/open-apis/authen/v1/authorize?${params.toString()}`;
  }

  private async requestJson<T>(path: string, init: RequestInit): Promise<FeishuEnvelope<T>> {
    const response = await this.fetcher(`${this.config.baseUrl}${path}`, init);
    if (!response.ok) throw new DocumentError("unauthorized");
    const payload = await response.json().catch(() => null) as FeishuEnvelope<T> | null;
    if (!payload || (typeof payload.code === "number" && payload.code !== 0)) {
      throw new DocumentError("unauthorized");
    }
    return payload;
  }

  private async tenantAccessToken(): Promise<string> {
    const payload = await this.requestJson<never>("/open-apis/auth/v3/tenant_access_token/internal", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ app_id: this.config.appId, app_secret: this.config.appSecret }),
    });
    if (!payload.tenant_access_token) throw new DocumentError("unauthorized");
    return payload.tenant_access_token;
  }

  private async appAccessToken(): Promise<string> {
    const payload = await this.requestJson<never>("/open-apis/auth/v3/app_access_token/internal", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ app_id: this.config.appId, app_secret: this.config.appSecret }),
    });
    if (!payload.app_access_token) throw new DocumentError("unauthorized");
    return payload.app_access_token;
  }

  async exchangeCode(code: string): Promise<DirectoryUser> {
    if (!code.trim()) throw new DocumentError("unauthorized");
    const appToken = await this.appAccessToken();
    const tokenRes = await this.requestJson<{ access_token?: string }>("/open-apis/authen/v1/oidc/access_token", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${appToken}`,
      },
      body: JSON.stringify({ grant_type: "authorization_code", code }),
    });
    const userAccessToken = tokenRes.data?.access_token;
    if (!userAccessToken) throw new DocumentError("unauthorized");

    const infoRes = await this.requestJson<{
      union_id?: string;
      open_id?: string;
      tenant_key?: string;
      name?: string;
    }>("/open-apis/authen/v1/user_info", {
      method: "GET",
      headers: { authorization: `Bearer ${userAccessToken}` },
    });
    const externalUserId = infoRes.data?.union_id || infoRes.data?.open_id || "";
    const tenantId = infoRes.data?.tenant_key || "";
    const displayName = infoRes.data?.name || externalUserId;
    if (!externalUserId || !tenantId) throw new DocumentError("unauthorized");

    const userKey = makeUserKey("feishu", tenantId, externalUserId);
    // 尝试用通讯录接口补全真实部门归属；若个人测试团队未开通通讯录读权，回落为租户根部门，仍可登录验证主链路。
    const verified = await this.verifyUser(userKey).catch(() => null);
    if (verified) return verified;
    return {
      provider: "feishu",
      tenantId,
      externalUserId,
      userKey,
      displayName,
      primaryDepartmentId: "0",
      departmentIds: ["0"],
      status: "active",
    };
  }

  async listDepartments(): Promise<DepartmentNode[]> {
    const token = await this.tenantAccessToken();
    const res = await this.requestJson<{
      items?: Array<{ open_department_id?: string; department_id?: string; name?: string; parent_department_id?: string }>;
    }>("/open-apis/contact/v3/departments?fetch_child=true&department_id_type=open_department_id", {
      method: "GET",
      headers: { authorization: `Bearer ${token}` },
    });
    const nodes: DepartmentNode[] = [{ id: "0", name: "根部门", parentId: null }];
    for (const item of res.data?.items ?? []) {
      const id = item.open_department_id || item.department_id;
      if (!id) continue;
      nodes.push({
        id,
        name: item.name || id,
        parentId: item.parent_department_id || "0",
      });
    }
    return nodes;
  }

  async listUsers(): Promise<DirectoryUser[]> {
    const token = await this.tenantAccessToken();
    const departments = await this.listDepartments();
    const res = await this.requestJson<{
      items?: Array<{
        union_id?: string;
        open_id?: string;
        name?: string;
        department_ids?: string[];
        status?: { is_activated?: boolean; is_resigned?: boolean; is_frozen?: boolean };
      }>;
    }>("/open-apis/contact/v3/users?department_id=0&department_id_type=open_department_id&user_id_type=open_id", {
      method: "GET",
      headers: { authorization: `Bearer ${token}` },
    });
    return (res.data?.items ?? []).flatMap((item) => {
      const externalUserId = item.union_id || item.open_id || "";
      if (!externalUserId) return [];
      const primary = item.department_ids?.[0] || "0";
      const active = Boolean(item.status?.is_activated) && !item.status?.is_resigned && !item.status?.is_frozen;
      return [{
        provider: "feishu",
        tenantId: this.config.appId,
        externalUserId,
        userKey: makeUserKey("feishu", this.config.appId, externalUserId),
        displayName: item.name || externalUserId,
        primaryDepartmentId: primary,
        departmentIds: ancestorChain(departments, primary),
        status: active ? "active" : "inactive",
      }];
    });
  }

  async verifyUser(userKey: string): Promise<DirectoryUser | null> {
    const parts = userKey.split(":");
    if (parts.length !== 3 || parts[0] !== "feishu") return null;
    const [, tenantId, externalUserId] = parts;
    const token = await this.tenantAccessToken();
    const idType = externalUserId.startsWith("on_") ? "union_id" : "open_id";
    const res = await this.requestJson<{
      user?: {
        name?: string;
        department_ids?: string[];
        status?: { is_activated?: boolean; is_resigned?: boolean; is_frozen?: boolean };
      };
    }>(`/open-apis/contact/v3/users/${encodeURIComponent(externalUserId)}?user_id_type=${idType}&department_id_type=open_department_id`, {
      method: "GET",
      headers: { authorization: `Bearer ${token}` },
    });
    const user = res.data?.user;
    if (!user) return null;
    const active = Boolean(user.status?.is_activated) && !user.status?.is_resigned && !user.status?.is_frozen;
    const departments = await this.listDepartments().catch(() => [{ id: "0", name: "根部门", parentId: null }]);
    const primary = user.department_ids?.[0] || "0";
    return {
      provider: "feishu",
      tenantId,
      externalUserId,
      userKey,
      displayName: user.name || externalUserId,
      primaryDepartmentId: primary,
      departmentIds: ancestorChain(departments, primary),
      status: active ? "active" : "inactive",
    };
  }
}
