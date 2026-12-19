"use client";

import { useCallback, useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import type { ActorContext, AuthProviderName, DepartmentNode, DirectoryUser } from "../../modules/auth/types";
import { AppShell } from "../shell/app-shell";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { cn } from "@/lib/utils";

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
      toast.error(data.error?.message ?? "身份服务暂不可用，请检查配置。");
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
      toast.error("无法连接本地服务，请检查服务是否运行。");
    }
  }, [applyMe]);

  useEffect(() => {
    const controller = new AbortController();
    void fetch("/api/auth/me", { cache: "no-store", signal: AbortSignal.any([controller.signal, AbortSignal.timeout(10000)]) })
      .then(async (response) => {
        const data = await response.json() as AuthMeResponse;
        if (!controller.signal.aborted) applyMe(response.ok, data);
      })
      .catch(() => { if (!controller.signal.aborted) toast.error("无法连接本地服务，请检查服务是否运行。"); })
      .finally(() => { if (!controller.signal.aborted) setLoading(false); });
    return () => controller.abort();
  }, [applyMe]);

  const deptName = (id: string) => departments.find((d) => d.id === id)?.name ?? id;
  const deptItems = departments.map((dept) => ({ value: dept.id, label: dept.name }));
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
        toast.error(data.error?.message ?? "模拟组织变更失败。");
        return;
      }
      await load();
      toast.success(successText);
    } catch {
      toast.error("请求中断，请重试。");
    } finally {
      setBusy(false);
    }
  }

  async function logout() {
    try {
      await fetch("/api/auth/logout", { method: "POST" });
    } finally {
      toast.success("已退出登录。");
      router.push("/login");
    }
  }

  return (
    <AppShell active="settings" breadcrumb="设置" user={actor ? { name: actor.displayName, meta: userMeta } : null}
      onLogout={() => void logout()}>
      <main className="flex flex-col gap-6">
        <header className="flex flex-wrap items-end justify-between gap-6">
          <div>
            <p className="font-mono text-[11px] font-semibold tracking-[0.16em] text-primary uppercase">Settings / Identity</p>
            <h1 className="mt-2 text-2xl font-bold tracking-tight">设置<span className="text-primary">.</span></h1>
            <p className="mt-1 max-w-[76ch] text-sm text-ink-muted">查看当前身份源，并在隔离测试身份源下模拟调岗与停用，用于验证授权与会话撤权逻辑。</p>
          </div>
        </header>

        {loading ? <p className="text-sm text-ink-muted">正在加载身份配置…</p> : null}

        {!loading && provider === "mock" ? (
          <Card>
            <CardHeader className="flex-row items-center justify-between gap-3">
              <CardTitle className="text-base">
                测试组织模拟
                <span className="ml-2 text-sm font-normal text-ink-muted">{mockUsers.length} 个账号</span>
              </CardTitle>
              <Button variant="outline" size="sm" disabled={busy}
                onClick={() => void updateOrg({ reset: true }, "已恢复默认测试组织结构。")}>
                恢复默认组织
              </Button>
            </CardHeader>
            <CardContent className="px-0">
              <ul className="flex flex-col">
                {mockUsers.map((user) => (
                  <li key={user.userKey}
                    className={cn("flex flex-wrap items-center justify-between gap-3 border-t border-border px-4 py-3 first:border-t-0",
                      user.status === "inactive" && "opacity-60")}>
                    <div className="flex min-w-[220px] flex-col gap-1">
                      <div className="flex items-center gap-2">
                        <strong className="text-[13px]">{user.displayName}</strong>
                        <Badge variant={user.status === "active" ? "secondary" : "destructive"}
                          className={cn(user.status === "active" && "bg-success-soft text-success")}>
                          {user.status === "active" ? "在职" : "已停用"}
                        </Badge>
                      </div>
                      <p className="text-xs text-ink-muted">账号：{user.externalUserId} · 部门：{deptName(user.primaryDepartmentId)}</p>
                    </div>
                    <div className="flex items-center gap-2">
                      <Select
                        items={deptItems}
                        value={user.primaryDepartmentId}
                        disabled={busy}
                        onValueChange={(value) => void updateOrg(
                          { userKey: user.userKey, primaryDepartmentId: value as string },
                          `已模拟「${user.displayName}」调岗至 ${deptName(value as string)}。`,
                        )}
                      >
                        <SelectTrigger size="sm" className="min-w-[160px]" aria-label={`模拟 ${user.displayName} 调岗`}>
                          <SelectValue />
                        </SelectTrigger>
                        <SelectContent>
                          {departments.map((dept) => (
                            <SelectItem key={dept.id} value={dept.id}>{dept.name}</SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                      <Button variant="outline" size="sm" disabled={busy}
                        onClick={() => void updateOrg(
                          { userKey: user.userKey, status: user.status === "active" ? "inactive" : "active" },
                          user.status === "active"
                            ? `已模拟「${user.displayName}」离职停用，其会话已撤销。`
                            : `已恢复「${user.displayName}」在职状态。`,
                        )}>
                        {user.status === "active" ? "模拟停用" : "恢复在职"}
                      </Button>
                    </div>
                  </li>
                ))}
              </ul>
            </CardContent>
          </Card>
        ) : null}

        {!loading && provider === "feishu" ? (
          <Card>
            <CardHeader>
              <CardTitle className="text-base">测试组织模拟</CardTitle>
            </CardHeader>
            <CardContent>
              <p className="text-sm text-ink-muted">
                当前身份源为飞书（生产），部门归属与在职状态由飞书同步，不支持本地模拟。该功能仅在非生产隔离测试身份源下可用。
              </p>
            </CardContent>
          </Card>
        ) : null}
      </main>
    </AppShell>
  );
}
