"use client";

import { useCallback, useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import type { ActorContext, AuthProviderName, DepartmentNode, DirectoryUser } from "../../modules/auth/types";
import { AppShell } from "../shell/app-shell";
import { toast } from "../ui/toast";

type AuthMeResponse = {
  provider?: AuthProviderName;
  actor?: ActorContext | null;
  departments?: DepartmentNode[];
  mockUsers?: DirectoryUser[];
  error?: { message?: string };
};

export function SettingsView() {
  const router = useRouter();
  const [provider, setProvider] = useState<AuthProviderName | null>(null);
  const [actor, setActor] = useState<ActorContext | null>(null);
  const [departments, setDepartments] = useState<DepartmentNode[]>([]);
  const [mockUsers, setMockUsers] = useState<DirectoryUser[]>([]);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);

  const applyMe = useCallback((ok: boolean, data: AuthMeResponse) => {
    if (!ok) {
      toast(data.error?.message ?? "身份服务暂不可用，请检查配置。", "error");
      return;
    }
    setProvider(data.provider ?? null);
    setActor(data.actor ?? null);
    setDepartments(data.departments ?? []);
    setMockUsers(data.mockUsers ?? []);
  }, []);

  const load = useCallback(async () => {
    try {
      const response = await fetch("/api/auth/me", { cache: "no-store", signal: AbortSignal.timeout(10000) });
      const data = await response.json() as AuthMeResponse;
      applyMe(response.ok, data);
    } catch {
      toast("无法连接本地服务，请检查服务是否运行。", "error");
    }
  }, [applyMe]);

  useEffect(() => {
    const controller = new AbortController();
    void fetch("/api/auth/me", { cache: "no-store", signal: AbortSignal.any([controller.signal, AbortSignal.timeout(10000)]) })
      .then(async (response) => {
        const data = await response.json() as AuthMeResponse;
        if (!controller.signal.aborted) applyMe(response.ok, data);
      })
      .catch(() => { if (!controller.signal.aborted) toast("无法连接本地服务，请检查服务是否运行。", "error"); })
      .finally(() => { if (!controller.signal.aborted) setLoading(false); });
    return () => controller.abort();
  }, [applyMe]);

  const deptName = (id: string) => departments.find((d) => d.id === id)?.name ?? id;
  const userMeta = actor
    ? `${deptName(actor.primaryDepartmentId)}${actor.isPlatformAdmin ? " · 平台管理员" : actor.deptAdminScopes.length ? " · 部门管理员" : ""}`
    : "";

  async function updateOrg(payload: Record<string, unknown>, successText: string) {
    if (busy) return;
    setBusy(true);
    try {
      const response = await fetch("/api/auth/mock/org-state", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(payload),
      });
      const data = await response.json() as { error?: { message?: string } };
      if (!response.ok) {
        toast(data.error?.message ?? "模拟组织变更失败。", "error");
        return;
      }
      await load();
      toast(successText, "success");
    } catch {
      toast("请求中断，请重试。", "error");
    } finally {
      setBusy(false);
    }
  }

  async function logout() {
    try {
      await fetch("/api/auth/logout", { method: "POST" });
    } finally {
      toast("已退出登录。", "success");
      router.push("/login");
    }
  }

  return (
    <AppShell active="settings" breadcrumb="设置" user={actor ? { name: actor.displayName, meta: userMeta } : null}
      onLogout={() => void logout()}>
      <main className="workspace document-workspace">
        <section className="document-intro">
          <div>
            <p className="eyebrow">SETTINGS / IDENTITY</p>
            <h1>设置<span className="title-dot">.</span></h1>
            <p className="summary">查看当前身份源，并在隔离测试身份源下模拟调岗与停用，用于验证授权与会话撤权逻辑。</p>
          </div>
        </section>

        {loading ? <p className="summary">正在加载身份配置…</p> : null}

        {!loading && provider === "mock" ? (
          <section className="document-list">
            <div className="list-heading">
              <h2>测试组织模拟 <span>{mockUsers.length} 个账号</span></h2>
              <button className="text-button" disabled={busy}
                onClick={() => void updateOrg({ reset: true }, "已恢复默认测试组织结构。")}>
                恢复默认组织
              </button>
            </div>
            <div className="settings-org-list">
              {mockUsers.map((user) => (
                <article key={user.userKey} className={`settings-org-item${user.status === "inactive" ? " is-inactive" : ""}`}>
                  <div className="settings-org-head">
                    <strong>{user.displayName}</strong>
                    <span className={`status-badge ${user.status === "active" ? "parse-ok" : "parse-failed"}`}>
                      {user.status === "active" ? "在职" : "已停用"}
                    </span>
                  </div>
                  <p className="settings-org-meta">账号：{user.externalUserId} · 部门：{deptName(user.primaryDepartmentId)}</p>
                  <div className="settings-org-actions">
                    <select className="type-select settings-org-select" aria-label={`模拟 ${user.displayName} 调岗`}
                      value={user.primaryDepartmentId} disabled={busy}
                      onChange={(event) => void updateOrg(
                        { userKey: user.userKey, primaryDepartmentId: event.target.value },
                        `已模拟「${user.displayName}」调岗至 ${deptName(event.target.value)}。`,
                      )}>
                      {departments.map((dept) => <option key={dept.id} value={dept.id}>{dept.name}</option>)}
                    </select>
                    <button className="text-button" disabled={busy}
                      onClick={() => void updateOrg(
                        { userKey: user.userKey, status: user.status === "active" ? "inactive" : "active" },
                        user.status === "active"
                          ? `已模拟「${user.displayName}」离职停用，其会话已撤销。`
                          : `已恢复「${user.displayName}」在职状态。`,
                      )}>
                      {user.status === "active" ? "模拟停用" : "恢复在职"}
                    </button>
                  </div>
                </article>
              ))}
            </div>
          </section>
        ) : null}

        {!loading && provider === "feishu" ? (
          <section className="document-list">
            <div className="list-heading"><h2>测试组织模拟</h2></div>
            <p className="summary">当前身份源为飞书（生产），部门归属与在职状态由飞书同步，不支持本地模拟。该功能仅在非生产隔离测试身份源下可用。</p>
          </section>
        ) : null}
      </main>
    </AppShell>
  );
}
