"use client";

import { useCallback, useEffect, useMemo, useState, type ReactNode } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Building2, ChevronRight } from "lucide-react";
import { toast } from "sonner";
import type { ManagedMemberView } from "../../modules/auth/service";
import { expandSubtree } from "../../modules/auth/types";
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
  // 左侧部门树选中项：null 表示「全部」；折叠集合默认为空即全部展开。
  const [selectedDeptId, setSelectedDeptId] = useState<string | null>(null);
  const [collapsedDeptIds, setCollapsedDeptIds] = useState<Set<string>>(new Set());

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
  const userMeta = actor
    ? `${deptName(actor.primaryDepartmentId)}${actor.isPlatformAdmin ? " · 平台管理员" : actor.deptAdminScopes.length ? " · 部门管理员" : ""}`
    : "";

  const childrenByParent = useMemo(() => {
    const map = new Map<string | null, DepartmentNode[]>();
    for (const dept of departments) {
      const list = map.get(dept.parentId) ?? [];
      list.push(dept);
      map.set(dept.parentId, list);
    }
    return map;
  }, [departments]);

  const roots = childrenByParent.get(null) ?? [];

  // 每个部门（含子部门）下的成员数，与点击该部门后的过滤口径一致。
  const subtreeMemberCount = useMemo(() => {
    const map = new Map<string, number>();
    const membersByDept = new Map<string, number>();
    for (const member of members) {
      membersByDept.set(member.primaryDepartmentId, (membersByDept.get(member.primaryDepartmentId) ?? 0) + 1);
    }
    for (const dept of departments) {
      const ids = expandSubtree(departments, [dept.id]);
      map.set(dept.id, ids.reduce((sum, id) => sum + (membersByDept.get(id) ?? 0), 0));
    }
    return map;
  }, [departments, members]);

  const visibleMembers = useMemo(() => {
    if (!selectedDeptId) return members;
    const ids = expandSubtree(departments, [selectedDeptId]);
    return members.filter((member) => ids.includes(member.primaryDepartmentId));
  }, [members, departments, selectedDeptId]);

  const selectedDeptName = selectedDeptId ? deptName(selectedDeptId) : "全部";

  function renderDeptNode(dept: DepartmentNode, depth: number): ReactNode {
    const children = childrenByParent.get(dept.id) ?? [];
    const hasChildren = children.length > 0;
    const expanded = !collapsedDeptIds.has(dept.id);
    return (
      <li key={dept.id}>
        <div className="flex items-center gap-0.5" style={{ paddingLeft: depth * 12 }}>
          {hasChildren ? (
            <button
              type="button"
              onClick={() => setCollapsedDeptIds((prev) => {
                const next = new Set(prev);
                if (next.has(dept.id)) next.delete(dept.id);
                else next.add(dept.id);
                return next;
              })}
              className="grid size-5 shrink-0 place-items-center rounded text-subtle transition-colors hover:bg-muted"
              aria-label={expanded ? `收起 ${dept.name}` : `展开 ${dept.name}`}
              aria-expanded={expanded}
            >
              <ChevronRight className={cn("size-3.5 transition-transform", expanded && "rotate-90")} aria-hidden="true" />
            </button>
          ) : (
            <span className="size-5 shrink-0" aria-hidden="true" />
          )}
          <button
            type="button"
            onClick={() => setSelectedDeptId(dept.id)}
            className={cn(
              "flex flex-1 items-center gap-2 rounded-md px-2 py-1.5 text-left text-[13px] transition-colors hover:bg-muted",
              selectedDeptId === dept.id && "bg-primary-soft font-semibold text-primary hover:bg-primary-soft",
            )}
          >
            <span className="flex-1 truncate">{dept.name}</span>
            <span className="shrink-0 text-[11px] text-ink-muted">{subtreeMemberCount.get(dept.id) ?? 0}</span>
          </button>
        </div>
        {hasChildren && expanded ? (
          <ul className="flex flex-col">{children.map((child) => renderDeptNode(child, depth + 1))}</ul>
        ) : null}
      </li>
    );
  }

  return (
    <AppShell active="permissions" breadcrumb="权限配置" user={actor ? { name: actor.displayName, meta: userMeta } : null}
      showBusiness={Boolean(actor?.isPlatformAdmin)}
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
          <div className="grid grid-cols-[260px_minmax(0,1fr)] items-start gap-4 max-[1200px]:grid-cols-1">
            <Card>
              <CardHeader className="gap-1">
                <CardTitle className="text-base">部门组织</CardTitle>
                <p className="text-xs text-ink-muted">点击部门筛选右侧人员（含子部门）</p>
              </CardHeader>
              <CardContent className="px-2 pb-3">
                <ul className="flex flex-col">
                  <li>
                    <button
                      type="button"
                      onClick={() => setSelectedDeptId(null)}
                      className={cn(
                        "flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-[13px] transition-colors hover:bg-muted",
                        selectedDeptId === null && "bg-primary-soft font-semibold text-primary hover:bg-primary-soft",
                      )}
                    >
                      <Building2 className="size-3.5 shrink-0" aria-hidden="true" />
                      <span className="flex-1 truncate">全部</span>
                      <span className="shrink-0 text-[11px] text-ink-muted">{members.length}</span>
                    </button>
                  </li>
                  {roots.map((dept) => renderDeptNode(dept, 0))}
                </ul>
              </CardContent>
            </Card>

            <Card className="min-w-0">
              <CardHeader className="flex-row items-center justify-between gap-3">
                <CardTitle className="text-base">
                  {selectedDeptId ? `${selectedDeptName} · 人员（含子部门）` : "全部可见人员"}
                  <span className="ml-2 text-sm font-normal text-ink-muted">{visibleMembers.length} 人</span>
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
                    {visibleMembers.map((member) => {
                      // 已在管辖中的部门不再出现在「新增管辖」下拉里，避免重复设置或覆盖已有下放开关。
                      const managedIds = new Set(member.deptAdminScopes.map((scope) => scope.departmentId));
                      const assignableDepts = departments.filter((dept) => !managedIds.has(dept.id));
                      const assignableItems = assignableDepts.map((dept) => ({ value: dept.id, label: dept.name }));
                      const fallbackDept = assignableDepts.some((dept) => dept.id === member.primaryDepartmentId)
                        ? member.primaryDepartmentId
                        : assignableDepts[0]?.id ?? "";
                      const draft = draftDept[member.userKey];
                      const selectedDept = draft && assignableDepts.some((dept) => dept.id === draft) ? draft : fallbackDept;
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
                                {assignableDepts.length > 0 ? (
                                  <div className="flex items-center gap-2">
                                    <Select
                                      items={assignableItems}
                                      value={selectedDept}
                                      disabled={busyKey !== null}
                                      onValueChange={(value) => setDraftDept((prev) => ({ ...prev, [member.userKey]: value as string }))}
                                    >
                                      <SelectTrigger size="sm" className="min-w-[150px]" aria-label={`为 ${member.displayName} 指定管辖部门`}>
                                        <SelectValue />
                                      </SelectTrigger>
                                      <SelectContent>
                                        {assignableDepts.map((dept) => (
                                          <SelectItem key={dept.id} value={dept.id}>{dept.name}</SelectItem>
                                        ))}
                                      </SelectContent>
                                    </Select>
                                    <Button
                                      type="button"
                                      variant="outline"
                                      size="sm"
                                      disabled={busyKey !== null || member.status !== "active" || !selectedDept}
                                      onClick={() => void updateDeptAdmin(member, selectedDept, true, false)}
                                    >
                                      设为部门管理员
                                    </Button>
                                  </div>
                                ) : (
                                  <p className="text-xs text-ink-muted">已管辖全部部门</p>
                                )}
                              </div>
                            </TableCell>
                          ) : null}
                        </TableRow>
                      );
                    })}
                    {visibleMembers.length === 0 ? (
                      <TableRow>
                        <TableCell colSpan={actor?.isPlatformAdmin ? 5 : 4} className="pl-4 text-sm text-ink-muted">
                          该部门下暂无可管理的人员。
                        </TableCell>
                      </TableRow>
                    ) : null}
                  </TableBody>
                </Table>
              </CardContent>
            </Card>
          </div>
        ) : null}
      </main>
    </AppShell>
  );
}
