"use client";

import { useCallback, useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import type { AuthProviderName, DepartmentNode, DirectoryUser } from "../../modules/auth/types";
import { toast } from "../ui/toast";

type AuthMeResponse = {
  provider?: AuthProviderName;
  departments?: DepartmentNode[];
  mockUsers?: DirectoryUser[];
  error?: { message?: string };
};

export function LoginView() {
  const router = useRouter();
  const [provider, setProvider] = useState<AuthProviderName | null>(null);
  const [departments, setDepartments] = useState<DepartmentNode[]>([]);
  const [mockUsers, setMockUsers] = useState<DirectoryUser[]>([]);
  const [externalUserId, setExternalUserId] = useState("");
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);

  const applyMe = useCallback((ok: boolean, data: AuthMeResponse) => {
    if (!ok) {
      toast(data.error?.message ?? "身份服务暂不可用，请检查配置。", "error");
      return;
    }
    const users = data.mockUsers ?? [];
    setProvider(data.provider ?? null);
    setDepartments(data.departments ?? []);
    setMockUsers(users);
    // 默认选中首个在职身份，保证登录入口有默认值。
    setExternalUserId((current) => current || users.find((user) => user.status === "active")?.externalUserId || users[0]?.externalUserId || "");
  }, []);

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
  const selected = mockUsers.find((user) => user.externalUserId === externalUserId) ?? null;

  async function mockLogin() {
    if (busy || !externalUserId) return;
    setBusy(true);
    try {
      const response = await fetch("/api/auth/mock/login", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ externalUserId }),
      });
      const data = await response.json() as { error?: { message?: string } };
      if (!response.ok) {
        toast(data.error?.message ?? "登录失败，请重试。", "error");
        return;
      }
      router.push("/");
      router.refresh();
    } catch {
      toast("登录请求中断，请重试。", "error");
    } finally {
      setBusy(false);
    }
  }

  return (
    <main className="login-page">
      {loading ? <p className="summary">正在加载身份配置…</p> : null}

      {!loading && provider === "feishu" ? (
        <section className="auth-card login-card">
          <h2>登录</h2>
          <p>使用飞书账号登录，部门归属与在职状态由飞书同步。</p>
          <a className="btn btn--primary auth-link-btn" href="/api/auth/login">使用飞书账号登录 ↗</a>
        </section>
      ) : null}

      {!loading && provider === "mock" ? (
        <section className="auth-card login-card">
          <h2>登录</h2>
          <label className="login-field">
            <span>身份</span>
            <select className="type-select login-select" value={externalUserId} disabled={busy}
              onChange={(event) => setExternalUserId(event.target.value)}>
              {mockUsers.map((user) => (
                <option key={user.userKey} value={user.externalUserId} disabled={user.status !== "active"}>
                  {user.displayName}（{deptName(user.primaryDepartmentId)}{user.status === "active" ? "" : " · 已停用"}）
                </option>
              ))}
            </select>
          </label>
          <p className="login-meta">
            {selected ? `账号：${selected.externalUserId} · 部门：${deptName(selected.primaryDepartmentId)}` : "暂无可登录身份。"}
          </p>
          <button className="btn btn--primary login-submit" disabled={busy || !externalUserId}
            onClick={() => void mockLogin()}>
            {busy ? "登录中…" : "登录"}
          </button>
        </section>
      ) : null}
    </main>
  );
}
