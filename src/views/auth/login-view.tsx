"use client";

import { useCallback, useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import type { AuthProviderName, DepartmentNode, DirectoryUser } from "../../modules/auth/types";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";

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
      toast.error(data.error?.message ?? "身份服务暂不可用，请检查配置。");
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
      .catch(() => { if (!controller.signal.aborted) toast.error("无法连接本地服务，请检查服务是否运行。"); })
      .finally(() => { if (!controller.signal.aborted) setLoading(false); });
    return () => controller.abort();
  }, [applyMe]);

  const deptName = (id: string) => departments.find((d) => d.id === id)?.name ?? id;
  const selected = mockUsers.find((user) => user.externalUserId === externalUserId) ?? null;
  const identityItems = mockUsers.map((user) => ({
    value: user.externalUserId,
    label: `${user.displayName}（${deptName(user.primaryDepartmentId)}${user.status === "active" ? "" : " · 已停用"}）`,
  }));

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
        toast.error(data.error?.message ?? "登录失败，请重试。");
        return;
      }
      router.push("/");
      router.refresh();
    } catch {
      toast.error("登录请求中断，请重试。");
    } finally {
      setBusy(false);
    }
  }

  return (
    <main className="flex min-h-dvh flex-col items-center justify-center p-5">
      {loading ? <p className="text-[13px] text-ink-muted">正在加载身份配置…</p> : null}

      {!loading && provider === "feishu" ? (
        <Card className="w-full max-w-[520px]">
          <CardHeader>
            <CardTitle>登录</CardTitle>
            <CardDescription>使用飞书账号登录，部门归属与在职状态由飞书同步。</CardDescription>
          </CardHeader>
          <CardContent>
            <Button nativeButton={false} render={<a href="/api/auth/login" />}>使用飞书账号登录 ↗</Button>
          </CardContent>
        </Card>
      ) : null}

      {!loading && provider === "mock" ? (
        <Card className="w-full max-w-[520px]">
          <CardHeader>
            <CardTitle>登录</CardTitle>
            <CardDescription>当前为隔离测试身份源，请选择测试角色进入体验。</CardDescription>
          </CardHeader>
          <CardContent className="flex flex-col gap-3">
            <div className="flex flex-col gap-2">
              <Label htmlFor="login-identity">身份</Label>
              <Select
                items={identityItems}
                value={externalUserId}
                onValueChange={(value) => setExternalUserId(value as string)}
                disabled={busy}
              >
                <SelectTrigger id="login-identity" className="w-full">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {mockUsers.map((user) => (
                    <SelectItem key={user.userKey} value={user.externalUserId} disabled={user.status !== "active"}>
                      {`${user.displayName}（${deptName(user.primaryDepartmentId)}${user.status === "active" ? "" : " · 已停用"}）`}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <p className="text-xs text-ink-muted">
              {selected ? `账号：${selected.externalUserId} · 部门：${deptName(selected.primaryDepartmentId)}` : "暂无可登录身份。"}
            </p>
            <Button className="w-full" disabled={busy || !externalUserId} onClick={() => void mockLogin()}>
              {busy ? "登录中…" : "登录"}
            </Button>
          </CardContent>
        </Card>
      ) : null}
    </main>
  );
}
