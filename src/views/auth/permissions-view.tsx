"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import type { ManagedMemberView } from "../../modules/auth/service";
import type { ActorContext, DepartmentNode } from "../../modules/auth/types";
import { AppShell } from "../shell/app-shell";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { cn } from "@/lib/utils";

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
      toast.error(data.error?.message ?? "无法读取权限配置。");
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
      toast.error("无法连接本地服务，请检查服务是否运行。");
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
      .catch(() => { if (!controller.signal.aborted) toast.error("无法连接本地服务，请检查服务是否运行。"); })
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
        toast.error(data.error?.message ?? "更新上传权限失败。");
        return;
      }
      await load();
      toast.success(`已${member.canUpload ? "关闭" : "开通"}「${member.displayName}」的资料上传权限。`);
    } catch {
      toast.error("请求中断，请重试。");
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
        toast.error(data.error?.message ?? "更新部门管理员配置失败。");
        return;
      }
      await load();
      toast.success(`已更新「${member.displayName}」的部门管理员与下放上传权配置。`);
    } catch {
      toast.error("请求中断，请重试。");
    } finally {
      setBusyKey(null);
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

  const deptName = (id: string) => departments.find((d) => d.id === id)?.name ?? id;
  const deptItems = departments.map((dept) => ({ value: dept.id, label: dept.name }));
  const userMeta = actor
    ? `${deptName(actor.primaryDepartmentId)}${actor.isPlatformAdmin ? " · 平台管理员" : actor.deptAdminScopes.length ? " · 部门管理员" : ""}`
    : "";

  return (
    <AppShell active="permissions" breadcrumb="权限配置" user={actor ? { name: actor.displayName, meta: userMeta } : null}
      onLogout={() => void logout()}>
      <main className="flex flex-col gap-6">
        <header className="flex flex-wrap items-end justify-between gap-6">
          <div>
            <p className="font-mono text-[11px] font-semibold tracking-[0.16em] text-primary uppercase">Governance / Upload &amp; Roles</p>
            <h1 className="mt-2 text-2xl font-bold tracking-tight">权限配置<span className="text-primary">.</span></h1>
            <p className="mt-1 max-w-[76ch] text-sm text-ink-muted">
              {actor?.isPlatformAdmin
                ? "平台管理员视角：可统一配置全员上传权限、指定部门管理员，并决定是否向部门领导下放「分配下属上传权限」。"
                : "部门领导视角：你已获下放授权，可在所辖部门（含子部门）范围内给下属开启或关闭上传权限。"}
            </p>
          </div>
        </header>

        {errorCode === "unauthorized" ? (
          <Alert className="max-w-[720px]">
            <AlertTitle>请先登录</AlertTitle>
            <AlertDescription>
              登录后可按你的平台职责管理上传权限。
              <Link href="/login" className="ml-1 font-medium">前往登录</Link>
            </AlertDescription>
          </Alert>
        ) : null}

        {errorCode === "permission_denied" ? (
          <Alert className="max-w-[720px]">
            <AlertTitle>当前身份无权限配置资格</AlertTitle>
            <AlertDescription>
              仅平台管理员，或已获平台管理员下放「可分配下属上传权限」的部门管理员可访问此页。
              <Link href="/" className="ml-1 font-medium">返回资料库</Link>
            </AlertDescription>
          </Alert>
        ) : null}

        {!loading && !errorCode ? (
          <Card>
            <CardHeader className="flex-row items-center justify-between gap-3">
              <CardTitle className="text-base">
                {actor?.isPlatformAdmin ? "全员权限列表" : "本部门（含子部门）下属上传权限"}
                <span className="ml-2 text-sm font-normal text-ink-muted">{members.length} 人</span>
              </CardTitle>
              <Button variant="outline" size="sm" onClick={() => void load()} disabled={busyKey !== null}>刷新</Button>
            </CardHeader>
            <CardContent className="px-0">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead className="pl-4">员工</TableHead>
                    <TableHead>所属部门</TableHead>
                    <TableHead>在职状态</TableHead>
                    <TableHead>上传权限</TableHead>
                    {actor?.isPlatformAdmin ? <TableHead className="pr-4">部门管理员与下放分配权</TableHead> : null}
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {members.map((member) => {
                    const selectedDept = draftDept[member.userKey] ?? member.primaryDepartmentId;
                    return (
                      <TableRow key={member.userKey}>
                        <TableCell className="pl-4 align-top">
                          <strong className="text-[13px]">{member.displayName}</strong>
                          <div className="text-xs text-ink-muted">{member.externalUserId}{member.isPlatformAdmin ? " · 平台管理员" : ""}</div>
                        </TableCell>
                        <TableCell className="align-top">{member.primaryDepartmentName}</TableCell>
                        <TableCell className="align-top">
                          <Badge variant={member.status === "active" ? "secondary" : "destructive"}
                            className={cn(member.status === "active" && "bg-success-soft text-success")}>
                            {member.status === "active" ? "在职" : "已停用"}
                          </Badge>
                        </TableCell>
                        <TableCell className="align-top">
                          <Button
                            type="button"
                            variant={member.canUpload ? "default" : "outline"}
                            size="sm"
                            disabled={busyKey !== null || member.status !== "active"}
                            onClick={() => void toggleUpload(member)}
                          >
                            {member.canUpload ? "已开通 · 点击关闭" : "未开通 · 点击开通"}
                          </Button>
                        </TableCell>
                        {actor?.isPlatformAdmin ? (
                          <TableCell className="align-top">
                            <div className="flex flex-col gap-2">
                              {member.deptAdminScopes.length > 0 ? (
                                member.deptAdminScopes.map((scope) => (
                                  <div key={scope.departmentId} className="flex flex-wrap items-center gap-2">
                                    <Badge variant="secondary" className="bg-primary-soft text-primary">管辖：{deptName(scope.departmentId)}</Badge>
                                    <Button
                                      type="button"
                                      variant={scope.canDelegateUpload ? "default" : "outline"}
                                      size="xs"
                                      disabled={busyKey !== null}
                                      onClick={() => void updateDeptAdmin(member, scope.departmentId, true, !scope.canDelegateUpload)}
                                    >
                                      {scope.canDelegateUpload ? "可分配下属上传 ✓" : "不可分配下属上传"}
                                    </Button>
                                    <Button
                                      type="button"
                                      variant="outline"
                                      size="xs"
                                      disabled={busyKey !== null}
                                      onClick={() => void updateDeptAdmin(member, scope.departmentId, false, false)}
                                    >
                                      撤销管理员
                                    </Button>
                                  </div>
                                ))
                              ) : null}
                              <div className="flex items-center gap-2">
                                <Select
                                  items={deptItems}
                                  value={selectedDept}
                                  disabled={busyKey !== null}
                                  onValueChange={(value) => setDraftDept((prev) => ({ ...prev, [member.userKey]: value as string }))}
                                >
                                  <SelectTrigger size="sm" className="min-w-[150px]" aria-label={`为 ${member.displayName} 指定管辖部门`}>
                                    <SelectValue />
                                  </SelectTrigger>
                                  <SelectContent>
                                    {departments.map((dept) => (
                                      <SelectItem key={dept.id} value={dept.id}>{dept.name}</SelectItem>
                                    ))}
                                  </SelectContent>
                                </Select>
                                <Button
                                  type="button"
                                  variant="outline"
                                  size="sm"
                                  disabled={busyKey !== null || member.status !== "active"}
                                  onClick={() => void updateDeptAdmin(member, selectedDept, true, false)}
                                >
                                  设为部门管理员
                                </Button>
                              </div>
                            </div>
                          </TableCell>
                        ) : null}
                      </TableRow>
                    );
                  })}
                </TableBody>
              </Table>
            </CardContent>
          </Card>
        ) : null}
      </main>
    </AppShell>
  );
}
