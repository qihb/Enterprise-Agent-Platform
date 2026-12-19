"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import type { ManagedMemberView } from "../../modules/auth/service";
import type { ActorContext, DepartmentNode } from "../../modules/auth/types";
import { AppShell } from "../shell/app-shell";
import { toast } from "../ui/toast";

type PermissionsResponse = {
  actor?: ActorContext;
  departments?: DepartmentNode[];
  members?: ManagedMemberView[];
  error?: { code?: string; message?: string };
};

export function PermissionsView() {
  const router = useRouter();
  const [actor, setActor] = useState<ActorContext | null>(null);
  const [departments, setDepartments] = useState<DepartmentNode[]>([]);
  const [members, setMembers] = useState<ManagedMemberView[]>([]);
  const [loading, setLoading] = useState(true);
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [errorCode, setErrorCode] = useState<string | null>(null);
  const [draftDept, setDraftDept] = useState<Record<string, string>>({});

  const applyPermissions = useCallback((ok: boolean, data: PermissionsResponse) => {
    if (!ok) {
      setErrorCode(data.error?.code ?? "permission_denied");
      toast(data.error?.message ?? "无法读取权限配置。", "error");
      setMembers([]);
      return;
    }
    setErrorCode(null);
    setActor(data.actor ?? null);
    setDepartments(data.departments ?? []);
    setMembers(data.members ?? []);
  }, []);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const response = await fetch("/api/admin/permissions", { cache: "no-store", signal: AbortSignal.timeout(10000) });
      const data = await response.json() as PermissionsResponse;
      applyPermissions(response.ok, data);
    } catch {
      toast("无法连接本地服务，请检查服务是否运行。", "error");
    } finally {
      setLoading(false);
    }
  }, [applyPermissions]);

  useEffect(() => {
    const controller = new AbortController();
    void fetch("/api/admin/permissions", { cache: "no-store", signal: AbortSignal.any([controller.signal, AbortSignal.timeout(10000)]) })
      .then(async (response) => {
        const data = await response.json() as PermissionsResponse;
        if (!controller.signal.aborted) applyPermissions(response.ok, data);
      })
      .catch(() => { if (!controller.signal.aborted) toast("无法连接本地服务，请检查服务是否运行。", "error"); })
      .finally(() => { if (!controller.signal.aborted) setLoading(false); });
    return () => controller.abort();
  }, [applyPermissions]);

  async function toggleUpload(member: ManagedMemberView) {
    if (busyKey) return;
    setBusyKey(member.userKey);
    try {
      const response = await fetch(`/api/admin/upload-permissions/${encodeURIComponent(member.userKey)}`, {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ canUpload: !member.canUpload }),
      });
      const data = await response.json() as { error?: { message?: string } };
      if (!response.ok) {
        toast(data.error?.message ?? "更新上传权限失败。", "error");
        return;
      }
      await load();
      toast(`已${member.canUpload ? "关闭" : "开通"}「${member.displayName}」的资料上传权限。`, "success");
    } catch {
      toast("请求中断，请重试。", "error");
    } finally {
      setBusyKey(null);
    }
  }

  async function updateDeptAdmin(
    member: ManagedMemberView,
    departmentId: string,
    enabled: boolean,
    canDelegateUpload: boolean,
  ) {
    if (busyKey || !departmentId) return;
    setBusyKey(member.userKey);
    try {
      const response = await fetch(`/api/admin/dept-admins/${encodeURIComponent(member.userKey)}`, {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ departmentId, enabled, canDelegateUpload }),
      });
      const data = await response.json() as { error?: { message?: string } };
      if (!response.ok) {
        toast(data.error?.message ?? "更新部门管理员配置失败。", "error");
        return;
      }
      await load();
      toast(`已更新「${member.displayName}」的部门管理员与下放上传权配置。`, "success");
    } catch {
      toast("请求中断，请重试。", "error");
    } finally {
      setBusyKey(null);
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

  const deptName = (id: string) => departments.find((d) => d.id === id)?.name ?? id;
  const userMeta = actor
    ? `${deptName(actor.primaryDepartmentId)}${actor.isPlatformAdmin ? " · 平台管理员" : actor.deptAdminScopes.length ? " · 部门管理员" : ""}`
    : "";

  return (
    <AppShell active="permissions" breadcrumb="权限配置" user={actor ? { name: actor.displayName, meta: userMeta } : null}
      onLogout={() => void logout()}>
      <main className="workspace document-workspace">
        <section className="document-intro">
          <div>
            <p className="eyebrow">GOVERNANCE / UPLOAD &amp; ROLES</p>
            <h1>权限配置<span className="title-dot">.</span></h1>
            <p className="summary">
              {actor?.isPlatformAdmin
                ? "平台管理员视角：可统一配置全员上传权限、指定部门管理员，并决定是否向部门领导下放「分配下属上传权限」。"
                : "部门领导视角：你已获下放授权，可在所辖部门（含子部门）范围内给下属开启或关闭上传权限。"}
            </p>
          </div>
        </section>

        {errorCode === "unauthorized" ? (
          <aside className="setup-note">
            <strong>请先登录</strong>
            <p>登录后可按你的平台职责管理上传权限。</p>
            <Link href="/login">前往登录</Link>
          </aside>
        ) : null}

        {errorCode === "permission_denied" ? (
          <aside className="setup-note">
            <strong>当前身份无权限配置资格</strong>
            <p>仅平台管理员，或已获平台管理员下放「可分配下属上传权限」的部门管理员可访问此页。</p>
            <Link href="/">返回资料库</Link>
          </aside>
        ) : null}

        {!loading && !errorCode ? (
          <section className="document-list">
            <div className="list-heading">
              <h2>{actor?.isPlatformAdmin ? "全员权限列表" : "本部门（含子部门）下属上传权限"} <span>{members.length} 人</span></h2>
              <button className="text-button" onClick={() => void load()} disabled={busyKey !== null}>刷新</button>
            </div>
            <div className="table-wrap">
              <table>
                <thead>
                  <tr>
                    <th>员工</th>
                    <th>所属部门</th>
                    <th>在职状态</th>
                    <th>上传权限</th>
                    {actor?.isPlatformAdmin ? <th>部门管理员与下放分配权</th> : null}
                  </tr>
                </thead>
                <tbody>
                  {members.map((member) => {
                    const selectedDept = draftDept[member.userKey] ?? member.primaryDepartmentId;
                    return (
                      <tr key={member.userKey}>
                        <td>
                          <strong>{member.displayName}</strong>
                          <div className="parse-hint">{member.externalUserId}{member.isPlatformAdmin ? " · 平台管理员" : ""}</div>
                        </td>
                        <td>{member.primaryDepartmentName}</td>
                        <td>
                          <span className={`status-badge ${member.status === "active" ? "parse-ok" : "parse-failed"}`}>
                            {member.status === "active" ? "在职" : "已停用"}
                          </span>
                        </td>
                        <td>
                          <button
                            type="button"
                            className={`perm-toggle${member.canUpload ? " active" : ""}`}
                            disabled={busyKey !== null || member.status !== "active"}
                            onClick={() => void toggleUpload(member)}
                          >
                            {member.canUpload ? "已开通 · 点击关闭" : "未开通 · 点击开通"}
                          </button>
                        </td>
                        {actor?.isPlatformAdmin ? (
                          <td>
                            {member.deptAdminScopes.length > 0 ? (
                              <div className="dept-scope-list">
                                {member.deptAdminScopes.map((scope) => (
                                  <div key={scope.departmentId} className="dept-scope-item">
                                    <span className="status-badge parse-active">管辖：{deptName(scope.departmentId)}</span>
                                    <button
                                      type="button"
                                      className={`perm-toggle${scope.canDelegateUpload ? " active" : ""}`}
                                      disabled={busyKey !== null}
                                      onClick={() => void updateDeptAdmin(member, scope.departmentId, true, !scope.canDelegateUpload)}
                                    >
                                      {scope.canDelegateUpload ? "可分配下属上传 ✓" : "不可分配下属上传"}
                                    </button>
                                    <button
                                      type="button"
                                      className="text-button"
                                      disabled={busyKey !== null}
                                      onClick={() => void updateDeptAdmin(member, scope.departmentId, false, false)}
                                    >
                                      撤销管理员
                                    </button>
                                  </div>
                                ))}
                              </div>
                            ) : null}
                            <div className="dept-assign-row">
                              <select
                                className="type-select"
                                aria-label={`为 ${member.displayName} 指定管辖部门`}
                                value={selectedDept}
                                disabled={busyKey !== null}
                                onChange={(event) => setDraftDept((prev) => ({ ...prev, [member.userKey]: event.target.value }))}
                              >
                                {departments.map((dept) => <option key={dept.id} value={dept.id}>{dept.name}</option>)}
                              </select>
                              <button
                                type="button"
                                className="text-button"
                                disabled={busyKey !== null || member.status !== "active"}
                                onClick={() => void updateDeptAdmin(member, selectedDept, true, false)}
                              >
                                设为部门管理员
                              </button>
                            </div>
                          </td>
                        ) : null}
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </section>
        ) : null}
      </main>
    </AppShell>
  );
}
