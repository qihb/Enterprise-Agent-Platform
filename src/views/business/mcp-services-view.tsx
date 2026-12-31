"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Plus, Trash2 } from "lucide-react";
import { toast } from "sonner";
import type { ActorContext } from "../../modules/auth/types";
import { AppShell } from "../shell/app-shell";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { cn } from "@/lib/utils";

// 与服务端保持一致的登记结构（仅类型，运行时不依赖服务端模块）。
type OperationRecord = {
  id: string;
  operationName: string;
  description: string;
  allowedParameters: string[];
  requiredParameters: string[];
  displayFields: string[];
  externalAllowed: boolean;
  timeoutMs: number;
};

type ServiceRecord = {
  id: string;
  name: string;
  endpoint: string;
  transport: string;
  status: "enabled" | "disabled";
  registeredBy: string;
  createdAt: string;
  updatedAt: string;
  credentialHint: string | null;
  operations: OperationRecord[];
};

type GrantRecord = {
  serviceId: string;
  subjectType: "user" | "department";
  subjectId: string;
  canUse: boolean;
  grantedBy: string;
  revokedAt: string | null;
  updatedAt: string;
};

type ServicesResponse = {
  actor?: ActorContext;
  services?: ServiceRecord[];
  grants?: GrantRecord[];
  error?: { code?: string; message?: string };
};

// 编辑态把「参数 / 字段」这类列表拍平成逗号分隔文本，减少表单噪音。
type OperationDraft = {
  operationName: string;
  description: string;
  allowedParameters: string;
  requiredParameters: string;
  displayFields: string;
  externalAllowed: boolean;
  timeoutMs: string;
};

function emptyDraft(): OperationDraft {
  return {
    operationName: "", description: "", allowedParameters: "", requiredParameters: "",
    displayFields: "", externalAllowed: false, timeoutMs: "5000",
  };
}

function toDraft(operation: OperationRecord): OperationDraft {
  return {
    operationName: operation.operationName,
    description: operation.description,
    allowedParameters: operation.allowedParameters.join(", "),
    requiredParameters: operation.requiredParameters.join(", "),
    displayFields: operation.displayFields.join(", "),
    externalAllowed: operation.externalAllowed,
    timeoutMs: String(operation.timeoutMs),
  };
}

function splitList(value: string): string[] {
  return [...new Set(value.split(/[,，\n]/).map((item) => item.trim()).filter(Boolean))];
}

function toPayload(draft: OperationDraft) {
  const timeoutMs = Number(draft.timeoutMs);
  return {
    operationName: draft.operationName.trim(),
    description: draft.description.trim() || undefined,
    allowedParameters: splitList(draft.allowedParameters),
    requiredParameters: splitList(draft.requiredParameters),
    displayFields: splitList(draft.displayFields),
    externalAllowed: draft.externalAllowed,
    timeoutMs: Number.isInteger(timeoutMs) ? timeoutMs : undefined,
  };
}

function OperationEditor({ drafts, onChange }: {
  drafts: OperationDraft[];
  onChange: (drafts: OperationDraft[]) => void;
}) {
  const update = (index: number, patch: Partial<OperationDraft>) => {
    onChange(drafts.map((draft, i) => (i === index ? { ...draft, ...patch } : draft)));
  };
  return (
    <div className="flex flex-col gap-3">
      {drafts.map((draft, index) => (
        <div key={index} className="flex flex-col gap-2 rounded-md border border-border p-3">
          <div className="grid gap-2 sm:grid-cols-2">
            <LabeledInput label="操作名（远端 MCP 工具名）" value={draft.operationName}
              onChange={(value) => update(index, { operationName: value })} placeholder="get_expense" />
            <LabeledInput label="说明" value={draft.description}
              onChange={(value) => update(index, { description: value })} placeholder="查询报销单状态" />
            <LabeledInput label="允许参数（逗号分隔）" value={draft.allowedParameters}
              onChange={(value) => update(index, { allowedParameters: value })} placeholder="id, owner" />
            <LabeledInput label="必填参数（须为允许参数子集）" value={draft.requiredParameters}
              onChange={(value) => update(index, { requiredParameters: value })} placeholder="id" />
            <LabeledInput label="可展示字段（逗号分隔）" value={draft.displayFields}
              onChange={(value) => update(index, { displayFields: value })} placeholder="id, status, amount" />
            <LabeledInput label="超时（毫秒，500–30000）" value={draft.timeoutMs}
              onChange={(value) => update(index, { timeoutMs: value })} placeholder="5000" />
          </div>
          <div className="flex items-center justify-between gap-3">
            <label className="flex items-center gap-2 text-[13px]">
              <Checkbox checked={draft.externalAllowed}
                onCheckedChange={(checked) => update(index, { externalAllowed: checked === true })} />
              允许把结果交给外部模型（未勾选只出结构化卡片）
            </label>
            <Button type="button" variant="ghost" size="sm" disabled={drafts.length <= 1}
              onClick={() => onChange(drafts.filter((_, i) => i !== index))}>
              <Trash2 />移除
            </Button>
          </div>
        </div>
      ))}
      <Button type="button" variant="outline" size="sm" className="self-start"
        onClick={() => onChange([...drafts, emptyDraft()])}>
        <Plus />新增操作
      </Button>
    </div>
  );
}

function LabeledInput({ label, value, onChange, placeholder }: {
  label: string; value: string; onChange: (value: string) => void; placeholder?: string;
}) {
  return (
    <label className="flex flex-col gap-1 text-[12px] text-ink-muted">
      {label}
      <Input value={value} placeholder={placeholder} onChange={(event) => onChange(event.target.value)} />
    </label>
  );
}

export function McpServicesView() {
  const router = useRouter();
  const [actor, setActor] = useState<ActorContext | null>(null);
  const [services, setServices] = useState<ServiceRecord[]>([]);
  const [grants, setGrants] = useState<GrantRecord[]>([]);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState<string | null>(null);
  const [errorCode, setErrorCode] = useState<string | null>(null);
  const [registering, setRegistering] = useState(false);
  const [form, setForm] = useState({ name: "", endpoint: "", credentialScheme: "none", credentialToken: "" });
  const [drafts, setDrafts] = useState<OperationDraft[]>([emptyDraft()]);
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [editId, setEditId] = useState<string | null>(null);
  const [editDrafts, setEditDrafts] = useState<OperationDraft[]>([]);
  const [credToken, setCredToken] = useState("");
  const [grantDraft, setGrantDraft] = useState({ subjectType: "department", subjectId: "" });

  const apply = useCallback((ok: boolean, data: ServicesResponse) => {
    if (!ok) {
      setErrorCode(data.error?.code ?? "permission_denied");
      toast.error(data.error?.message ?? "无法读取业务服务配置。");
      setServices([]);
      setGrants([]);
      return;
    }
    setErrorCode(null);
    setActor(data.actor ?? null);
    setServices(data.services ?? []);
    setGrants(data.grants ?? []);
  }, []);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const response = await fetch("/api/admin/mcp-services", { cache: "no-store", signal: AbortSignal.timeout(10000) });
      apply(response.ok, await response.json() as ServicesResponse);
    } catch {
      toast.error("无法连接本地服务，请检查服务是否运行。");
    } finally {
      setLoading(false);
    }
  }, [apply]);

  useEffect(() => {
    const controller = new AbortController();
    void fetch("/api/admin/mcp-services", { cache: "no-store", signal: AbortSignal.any([controller.signal, AbortSignal.timeout(10000)]) })
      .then(async (response) => {
        const data = await response.json() as ServicesResponse;
        if (!controller.signal.aborted) apply(response.ok, data);
      })
      .catch(() => { if (!controller.signal.aborted) toast.error("无法连接本地服务，请检查服务是否运行。"); })
      .finally(() => { if (!controller.signal.aborted) setLoading(false); });
    return () => controller.abort();
  }, [apply]);

  async function request(url: string, method: string, body: unknown): Promise<boolean> {
    const response = await fetch(url, {
      method,
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    });
    const data = await response.json() as { error?: { message?: string } };
    if (!response.ok) {
      toast.error(data.error?.message ?? "操作失败。");
      return false;
    }
    await load();
    return true;
  }

  async function register() {
    if (busy) return;
    setBusy("register");
    try {
      // 凭证随登记一起提交：只传「无」或「Bearer 明文令牌」，服务端加密落库、只回显提示。
      const credential = form.credentialScheme === "bearer"
        ? { scheme: "bearer" as const, token: form.credentialToken.trim() }
        : { scheme: "none" as const };
      const ok = await request("/api/admin/mcp-services", "POST", {
        name: form.name.trim(),
        endpoint: form.endpoint.trim(),
        operations: drafts.map(toPayload),
        credential,
      });
      if (ok) {
        toast.success("已登记业务服务（默认停用，请显式启用）。");
        setForm({ name: "", endpoint: "", credentialScheme: "none", credentialToken: "" });
        setDrafts([emptyDraft()]);
        setRegistering(false);
      }
    } catch {
      toast.error("请求中断，请重试。");
    } finally {
      setBusy(null);
    }
  }

  // 更新 / 清除服务访问凭证：只传方案与明文令牌，服务端加密后只回显提示，页面不留明文。
  async function saveCredential(service: ServiceRecord, credential: { scheme: "none" } | { scheme: "bearer"; token: string }) {
    if (busy) return;
    setBusy(service.id);
    try {
      const ok = await request(`/api/admin/mcp-services/${encodeURIComponent(service.id)}`, "PATCH", { credential });
      if (ok) {
        toast.success(credential.scheme === "none" ? "已清除访问凭证。" : "已更新访问凭证。");
        setCredToken("");
      }
    } catch {
      toast.error("请求中断，请重试。");
    } finally {
      setBusy(null);
    }
  }

  async function saveContract(service: ServiceRecord) {
    if (busy) return;
    setBusy(service.id);
    try {
      const ok = await request(`/api/admin/mcp-services/${encodeURIComponent(service.id)}`, "PATCH", {
        operations: editDrafts.map(toPayload),
      });
      if (ok) {
        toast.success(`已更新「${service.name}」的接口契约。`);
        setEditId(null);
      }
    } catch {
      toast.error("请求中断，请重试。");
    } finally {
      setBusy(null);
    }
  }

  async function toggleStatus(service: ServiceRecord) {
    if (busy) return;
    setBusy(service.id);
    try {
      const next = service.status === "enabled" ? "disabled" : "enabled";
      const ok = await request(`/api/admin/mcp-services/${encodeURIComponent(service.id)}`, "PATCH", { status: next });
      if (ok) {
        toast.success(next === "enabled"
          ? `已启用「${service.name}」。`
          : `已停用「${service.name}」；该服务在历史会话里的证据后续不再随新提问外发。`);
      }
    } catch {
      toast.error("请求中断，请重试。");
    } finally {
      setBusy(null);
    }
  }

  async function setGrant(service: ServiceRecord, subjectType: "user" | "department", subjectId: string, canUse: boolean) {
    if (busy) return;
    setBusy(service.id);
    try {
      const url = `/api/admin/mcp-services/${encodeURIComponent(service.id)}/grants/${encodeURIComponent(subjectId)}?subjectType=${subjectType}`;
      const ok = await request(url, "PUT", { canUse });
      if (ok) toast.success(canUse ? "已开通使用授权。" : "已撤销使用授权。");
    } catch {
      toast.error("请求中断，请重试。");
    } finally {
      setBusy(null);
    }
  }

  async function logout() {
    try { await fetch("/api/auth/logout", { method: "POST" }); }
    finally { toast.success("已退出登录。"); router.push("/login"); }
  }

  const userMeta = actor ? `${actor.displayName}${actor.isPlatformAdmin ? " · 平台管理员" : ""}` : "";

  return (
    <AppShell active="business" breadcrumb="业务服务" showBusiness user={actor ? { name: actor.displayName, meta: userMeta } : null}
      onLogout={() => void logout()}>
      <main className="flex flex-col gap-6">
        <header className="flex flex-wrap items-end justify-between gap-6">
          <div>
            <p className="font-mono text-[11px] font-semibold tracking-[0.16em] text-primary uppercase">Governance / Business Read-only</p>
            <h1 className="mt-2 text-2xl font-bold tracking-tight">业务服务<span className="text-primary">.</span></h1>
            <p className="mt-1 max-w-[76ch] text-sm text-ink-muted">
              登记只读业务服务与接口契约，启用后员工提问时平台按契约取数，并把员工身份带给业务系统，由源端决定返回内容。
              结果一律只读、只展示契约允许的字段；标了「允许外发」的结果才会交给外部模型。
            </p>
          </div>
          <Button onClick={() => setRegistering((value) => !value)}>{registering ? "收起登记表单" : "登记服务"}</Button>
        </header>

        {errorCode === "unauthorized" ? (
          <Alert className="max-w-[720px]">
            <AlertTitle>请先登录</AlertTitle>
            <AlertDescription>
              登录后可按职责管理业务服务。
              <Link href="/login" className="ml-1 font-medium">前往登录</Link>
            </AlertDescription>
          </Alert>
        ) : null}

        {errorCode === "permission_denied" ? (
          <Alert className="max-w-[720px]">
            <AlertTitle>当前身份无业务服务管理资格</AlertTitle>
            <AlertDescription>
              仅平台管理员可登记、启停业务服务与配置授权。
              <Link href="/" className="ml-1 font-medium">返回资料库</Link>
            </AlertDescription>
          </Alert>
        ) : null}

        {errorCode && errorCode !== "unauthorized" && errorCode !== "permission_denied" ? (
          <Alert variant="destructive" className="max-w-[720px]">
            <AlertTitle>无法读取业务服务配置</AlertTitle>
            <AlertDescription>
              {errorCode === "database_failed"
                ? "业务服务数据表尚未初始化，请先应用迁移 017，再刷新本页。"
                : errorCode === "not_configured"
                  ? "业务只读接入尚未配置（需设置 MCP_IDENTITY_SIGNING_KEY），请配置后重试。"
                  : `读取失败（错误码：${errorCode}），请稍后重试或联系平台管理员。`}
            </AlertDescription>
          </Alert>
        ) : null}

        {registering && !errorCode ? (
          <Card>
            <CardHeader><CardTitle className="text-base">登记业务服务</CardTitle></CardHeader>
            <CardContent className="flex flex-col gap-4">
              <div className="grid gap-2 sm:grid-cols-2">
                <LabeledInput label="服务名称" value={form.name}
                  onChange={(value) => setForm((prev) => ({ ...prev, name: value }))} placeholder="模拟 OA 报销服务" />
                <LabeledInput label="服务地址（http/https，MCP 只读端点）" value={form.endpoint}
                  onChange={(value) => setForm((prev) => ({ ...prev, endpoint: value }))} placeholder="http://127.0.0.1:3000/api/mock-oa" />
                <label className="flex flex-col gap-1 text-[12px] text-ink-muted">
                  访问凭证
                  <Select items={[{ value: "none", label: "无（仅平台自签身份头）" }, { value: "bearer", label: "Bearer 令牌" }]}
                    value={form.credentialScheme}
                    onValueChange={(value) => setForm((prev) => ({ ...prev, credentialScheme: value as string }))}>
                    <SelectTrigger size="sm" aria-label="访问凭证类型">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="none">无（仅平台自签身份头）</SelectItem>
                      <SelectItem value="bearer">Bearer 令牌</SelectItem>
                    </SelectContent>
                  </Select>
                </label>
                {form.credentialScheme === "bearer" ? (
                  <label className="flex flex-col gap-1 text-[12px] text-ink-muted">
                    令牌（加密保存，保存后只回显末 4 位）
                    <Input type="password" autoComplete="off" value={form.credentialToken}
                      onChange={(event) => setForm((prev) => ({ ...prev, credentialToken: event.target.value }))}
                      placeholder="粘贴 Apifox 访问令牌" />
                  </label>
                ) : null}
              </div>
              <OperationEditor drafts={drafts} onChange={setDrafts} />
              <div className="flex items-center gap-3">
                <Button disabled={busy !== null} onClick={() => void register()}>保存（默认停用）</Button>
                <span className="text-xs text-ink-muted">保存后默认停用，需在列表中显式启用才对外生效。</span>
              </div>
            </CardContent>
          </Card>
        ) : null}

        {!loading && !errorCode ? (
          <Card>
            <CardHeader className="flex-row items-center justify-between gap-3">
              <CardTitle className="text-base">已登记服务<span className="ml-2 text-sm font-normal text-ink-muted">{services.length} 个</span></CardTitle>
              <Button variant="outline" size="sm" onClick={() => void load()} disabled={busy !== null}>刷新</Button>
            </CardHeader>
            <CardContent className="px-0">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead className="pl-4">服务</TableHead>
                    <TableHead>状态</TableHead>
                    <TableHead>操作数</TableHead>
                    <TableHead className="pr-4">管理</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {services.map((service) => {
                    const serviceGrants = grants.filter((grant) => grant.serviceId === service.id);
                    const expanded = expandedId === service.id;
                    return (
                      <TableRow key={service.id}>
                        <TableCell colSpan={4} className="p-0">
                          <div className="flex items-center gap-3 px-4 py-2.5">
                            <div className="min-w-0 flex-1">
                              <strong className="text-[13px]">{service.name}</strong>
                              <div className="truncate font-mono text-xs text-ink-muted">{service.endpoint}</div>
                            </div>
                            <Badge variant={service.status === "enabled" ? "secondary" : "outline"}
                              className={cn(service.status === "enabled" && "bg-success-soft text-success")}>
                              {service.status === "enabled" ? "已启用" : "已停用"}
                            </Badge>
                            <span className="text-xs text-ink-muted">{service.operations.length} 个只读操作</span>
                            <Button variant="outline" size="sm" disabled={busy !== null}
                              onClick={() => void toggleStatus(service)}>
                              {service.status === "enabled" ? "停用" : "启用"}
                            </Button>
                            <Button variant="outline" size="sm" disabled={busy !== null}
                              onClick={() => {
                                setExpandedId(expanded ? null : service.id);
                                setEditId(null);
                              }}>
                              {expanded ? "收起" : "详情 / 契约 / 授权"}
                            </Button>
                          </div>

                          {expanded ? (
                            <div className="flex flex-col gap-4 border-t border-border bg-muted/30 px-4 py-3">
                              <section className="flex flex-col gap-2">
                                <div className="flex items-center justify-between">
                                  <h3 className="text-[13px] font-semibold">接口契约（只读）</h3>
                                  {editId === service.id ? (
                                    <div className="flex items-center gap-2">
                                      <Button variant="ghost" size="sm" disabled={busy !== null} onClick={() => setEditId(null)}>取消</Button>
                                      <Button size="sm" disabled={busy !== null} onClick={() => void saveContract(service)}>保存契约</Button>
                                    </div>
                                  ) : (
                                    <Button variant="outline" size="sm" disabled={busy !== null}
                                      onClick={() => { setEditId(service.id); setEditDrafts(service.operations.map(toDraft)); }}>
                                      编辑契约
                                    </Button>
                                  )}
                                </div>
                                {editId === service.id ? (
                                  <OperationEditor drafts={editDrafts} onChange={setEditDrafts} />
                                ) : (
                                  <ul className="flex flex-col gap-1 text-[13px]">
                                    {service.operations.map((operation) => (
                                      <li key={operation.id} className="rounded-md border border-border bg-card px-3 py-2">
                                        <div className="flex flex-wrap items-center gap-2">
                                          <strong className="font-mono text-xs">{operation.operationName}</strong>
                                          <span className="text-ink-muted">{operation.description || "（无说明）"}</span>
                                          <Badge variant={operation.externalAllowed ? "secondary" : "outline"}>
                                            {operation.externalAllowed ? "允许外发" : "仅出卡片"}
                                          </Badge>
                                          <span className="text-xs text-ink-muted">超时 {operation.timeoutMs}ms</span>
                                        </div>
                                        <div className="mt-1 text-xs text-ink-muted">
                                          参数：{operation.allowedParameters.join(", ") || "无"}
                                          {operation.requiredParameters.length ? `（必填：${operation.requiredParameters.join(", ")}）` : ""}
                                          ；可展示字段：{operation.displayFields.join(", ") || "无"}
                                        </div>
                                      </li>
                                    ))}
                                    {service.operations.length === 0 ? <li className="text-xs text-ink-muted">尚无契约操作。</li> : null}
                                  </ul>
                                )}
                              </section>

                              <section className="flex flex-col gap-2">
                                <h3 className="text-[13px] font-semibold">访问凭证</h3>
                                <div className="flex flex-wrap items-center gap-2 text-[13px]">
                                  <Badge variant={service.credentialHint ? "secondary" : "outline"}
                                    className={cn(service.credentialHint && "bg-success-soft text-success")}>
                                    {service.credentialHint ? "已配置" : "未配置"}
                                  </Badge>
                                  <span className="font-mono text-xs text-ink-muted">
                                    {service.credentialHint ?? "取数时仅带平台自签身份头；Apifox 等服务需配置 Bearer 令牌。"}
                                  </span>
                                </div>
                                <div className="flex flex-wrap items-center gap-2">
                                  <Input type="password" autoComplete="off" className="max-w-[360px]" value={credToken}
                                    placeholder="粘贴新的 Bearer 令牌（加密保存，不回显明文）"
                                    onChange={(event) => setCredToken(event.target.value)} />
                                  <Button size="sm" disabled={busy !== null || !credToken.trim()}
                                    onClick={() => void saveCredential(service, { scheme: "bearer", token: credToken.trim() })}>
                                    更新令牌
                                  </Button>
                                  {service.credentialHint ? (
                                    <Button variant="outline" size="sm" disabled={busy !== null}
                                      onClick={() => void saveCredential(service, { scheme: "none" })}>
                                      清除凭证
                                    </Button>
                                  ) : null}
                                </div>
                              </section>

                              <section className="flex flex-col gap-2">
                                <h3 className="text-[13px] font-semibold">使用授权（默认关闭）</h3>
                                <div className="flex flex-wrap items-center gap-2">
                                  <Select items={[{ value: "department", label: "部门" }, { value: "user", label: "员工" }]}
                                    value={grantDraft.subjectType}
                                    onValueChange={(value) => setGrantDraft((prev) => ({ ...prev, subjectType: value as string }))}>
                                    <SelectTrigger size="sm" className="min-w-[110px]" aria-label="授权主体类型">
                                      <SelectValue />
                                    </SelectTrigger>
                                    <SelectContent>
                                      <SelectItem value="department">部门</SelectItem>
                                      <SelectItem value="user">员工</SelectItem>
                                    </SelectContent>
                                  </Select>
                                  <Input className="max-w-[320px]" value={grantDraft.subjectId}
                                    placeholder={grantDraft.subjectType === "department" ? "dept-rd" : "mock:demo-corp:emp-a"}
                                    onChange={(event) => setGrantDraft((prev) => ({ ...prev, subjectId: event.target.value }))} />
                                  <Button size="sm" disabled={busy !== null || !grantDraft.subjectId.trim()}
                                    onClick={() => void setGrant(service, grantDraft.subjectType as "user" | "department", grantDraft.subjectId.trim(), true)}>
                                    开通
                                  </Button>
                                </div>
                                <ul className="flex flex-col gap-1 text-[13px]">
                                  {serviceGrants.map((grant) => (
                                    <li key={`${grant.subjectType}:${grant.subjectId}`}
                                      className="flex flex-wrap items-center gap-2 rounded-md border border-border bg-card px-3 py-2">
                                      <Badge variant="outline">{grant.subjectType === "department" ? "部门" : "员工"}</Badge>
                                      <span className="font-mono text-xs">{grant.subjectId}</span>
                                      <Badge variant={grant.canUse && !grant.revokedAt ? "secondary" : "destructive"}
                                        className={cn(grant.canUse && !grant.revokedAt && "bg-success-soft text-success")}>
                                        {grant.canUse && !grant.revokedAt ? "可使用" : "已撤销"}
                                      </Badge>
                                      {grant.canUse && !grant.revokedAt ? (
                                        <Button variant="outline" size="xs" disabled={busy !== null}
                                          onClick={() => void setGrant(service, grant.subjectType, grant.subjectId, false)}>
                                          撤销
                                        </Button>
                                      ) : null}
                                    </li>
                                  ))}
                                  {serviceGrants.length === 0 ? <li className="text-xs text-ink-muted">尚未配置授权，当前无人可用。</li> : null}
                                </ul>
                              </section>
                            </div>
                          ) : null}
                        </TableCell>
                      </TableRow>
                    );
                  })}
                  {services.length === 0 ? (
                    <TableRow>
                      <TableCell colSpan={4} className="pl-4 text-sm text-ink-muted">还没有登记任何业务服务。</TableCell>
                    </TableRow>
                  ) : null}
                </TableBody>
              </Table>
            </CardContent>
          </Card>
        ) : null}
      </main>
    </AppShell>
  );
}
