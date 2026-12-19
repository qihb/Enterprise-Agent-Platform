"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import type { ActorContext, AuthProviderName, DepartmentNode, DirectoryUser } from "../../modules/auth/types";

type AuthMeResponse = {
  provider?: AuthProviderName;
  actor?: ActorContext | null;
  departments?: DepartmentNode[];
  mockUsers?: DirectoryUser[];
  error?: { message?: string };
};

export function LoginView() {
  const router = useRouter();
  const [provider, setProvider] = useState<AuthProviderName | null>(null);
  const [actor, setActor] = useState<ActorContext | null>(null);
  const [departments, setDepartments] = useState<DepartmentNode[]>([]);
  const [mockUsers, setMockUsers] = useState<DirectoryUser[]>([]);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");

  const applyMe = useCallback((ok: boolean, data: AuthMeResponse) => {
    if (!ok) {
      setNotice(data.error?.message ?? "身份服务暂不可用，请检查配置。");
      return;
    }
    setProvider(data.provider ?? null);
    setActor(data.actor ?? null);
    setDepartments(data.departments ?? []);
    setMockUsers(data.mockUsers ?? []);
    setNotice("");
  }, []);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const response = await fetch("/api/auth/me", { cache: "no-store", signal: AbortSignal.timeout(10000) });
      const data = await response.json() as AuthMeResponse;
      applyMe(response.ok, data);
    } catch {
      setNotice("无法连接本地服务，请检查服务是否运行。");
    } finally {
      setLoading(false);
    }
  }, [applyMe]);

  useEffect(() => {
    const controller = new AbortController();
    void fetch("/api/auth/me", { cache: "no-store", signal: AbortSignal.any([controller.signal, AbortSignal.timeout(10000)]) })
      .then(async (response) => {
        const data = await response.json() as AuthMeResponse;
        if (!controller.signal.aborted) applyMe(response.ok, data);
      })
      .catch(() => { if (!controller.signal.aborted) setNotice("无法连接本地服务，请检查服务是否运行。"); })
      .finally(() => { if (!controller.signal.aborted) setLoading(false); });
    return () => controller.abort();
  }, [applyMe]);

  const deptName = (id: string) => departments.find((d) => d.id === id)?.name ?? id;

  async function mockLogin(externalUserId: string) {
    if (busy) return;
    setBusy(true);
    setNotice("");
    try {
      const response = await fetch("/api/auth/mock/login", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ externalUserId }),
      });
      const data = await response.json() as { error?: { message?: string } };
      if (!response.ok) {
        setNotice(data.error?.message ?? "登录失败，请重试。");
        return;
      }
      router.push("/");
      router.refresh();
    } catch {
      setNotice("登录请求中断，请重试。");
    } finally {
      setBusy(false);
    }
  }

  async function updateOrg(payload: Record<string, unknown>, successText: string) {
    if (busy) return;
    setBusy(true);
    setNotice("");
    try {
      const response = await fetch("/api/auth/mock/org-state", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(payload),
      });
      const data = await response.json() as { error?: { message?: string } };
      if (!response.ok) {
        setNotice(data.error?.message ?? "模拟组织变更失败。");
        return;
      }
      await load();
      setNotice(successText);
    } catch {
      setNotice("请求中断，请重试。");
    } finally {
      setBusy(false);
    }
  }

  return (
    <main className="workspace document-workspace">
      <header className="masthead">
        <Link className="wordmark" href="/">EAP / AUTH</Link>
        <nav className="auth-nav">
          <Link className="scope-link" href="/">返回资料库</Link>
        </nav>
      </header>
      <section className="document-intro">
        <div>
          <p className="eyebrow">IDENTITY / LOGIN</p>
          <h1>企业身份登录<span className="title-dot">.</span></h1>
          <p className="summary">
            {provider === "feishu"
              ? "使用飞书账号登录，部门归属与在职状态直接由飞书同步。"
              : "当前运行于非生产隔离测试身份源，可一键切换多角色账号并模拟调岗与停用。"}
          </p>
        </div>
      </section>

      {notice ? <p className="operation-notice visible" role="status">{notice}</p> : null}

      {actor ? (
        <aside className="setup-note">
          <strong>当前已登录：{actor.displayName}</strong>
          <p>所属部门：{deptName(actor.primaryDepartmentId)} · 上传权限：{actor.canUpload ? "已开通" : "未开通"}</p>
          <Link href="/">进入资料库</Link>
        </aside>
      ) : null}

      {loading ? <p className="summary">正在加载身份配置…</p> : null}

      {!loading && provider === "feishu" ? (
        <section className="auth-card">
          <h2>飞书登录</h2>
          <p>点击下方按钮跳转到飞书授权登录；首次登录个人测试团队将自动初始化平台管理员。</p>
          <a className="primary-button auth-link-btn" href="/api/auth/login">使用飞书账号登录 ↗</a>
        </section>
      ) : null}

      {!loading && provider === "mock" ? (
        <>
          <section className="auth-section">
            <div className="list-heading">
              <h2>测试身份列表 <span>{mockUsers.length} 个账号</span></h2>
              <button className="text-button" disabled={busy}
                onClick={() => void updateOrg({ reset: true }, "已恢复默认测试组织结构。")}>
                恢复默认组织
              </button>
            </div>
            <div className="auth-grid">
              {mockUsers.map((user) => (
                <article key={user.userKey} className={`auth-account-card${user.status === "inactive" ? " inactive" : ""}`}>
                  <div className="auth-account-head">
                    <strong>{user.displayName}</strong>
                    <span className={`status-badge ${user.status === "active" ? "parse-ok" : "parse-failed"}`}>
                      {user.status === "active" ? "在职" : "已停用"}
                    </span>
                  </div>
                  <p className="auth-account-meta">账号：{user.externalUserId} · 部门：{deptName(user.primaryDepartmentId)}</p>
                  <div className="auth-account-actions">
                    <button className="primary-button" disabled={busy || user.status !== "active"}
                      onClick={() => void mockLogin(user.externalUserId)}>
                      以此身份登录
                    </button>
                    <select className="type-select" aria-label={`模拟 ${user.displayName} 调岗`}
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
        </>
      ) : null}
    </main>
  );
}
