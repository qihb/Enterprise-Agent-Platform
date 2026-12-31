"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import dynamic from "next/dynamic";
import { useRouter, useSearchParams } from "next/navigation";
import { toast } from "sonner";
import { Download, Inbox, Info, Loader2, MoreHorizontal, Upload, X } from "lucide-react";
import type { ActorContext, AuthProviderName, DepartmentNode, DirectoryUser } from "../../modules/auth/types";
import type { DocumentClassification, DocumentListScope, DocumentStatus, DocumentView } from "../../modules/documents/types";
import { DOCUMENT_TYPES } from "../../modules/documents/taxonomy";
import type { ParseErrorCode, ParseStatus, SourceType } from "../../modules/parsing/types";
import { parseLabel, parseErrorReason, unitLabel } from "../../modules/parsing/labels";
import { MAX_UPLOAD_BYTES } from "../../modules/documents/errors";
import { AppShell } from "../shell/app-shell";
import { Alert, AlertAction, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { DropdownMenu, DropdownMenuContent, DropdownMenuGroup, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "@/components/ui/empty";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Progress } from "@/components/ui/progress";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { cn } from "@/lib/utils";

const DocumentPreview = dynamic(() => import("./preview").then((module) => module.DocumentPreview), { ssr: false });

// 上传格式白名单：扩展名 + 规范 MIME，按格式决定 XHR 的 Content-Type。
const UPLOAD_FORMATS: { sourceType: SourceType; ext: RegExp; mime: string }[] = [
  { sourceType: "pdf", ext: /\.pdf$/i, mime: "application/pdf" },
  {
    sourceType: "docx",
    ext: /\.docx$/i,
    mime: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  },
  { sourceType: "md", ext: /\.md$/i, mime: "text/markdown" },
  { sourceType: "txt", ext: /\.txt$/i, mime: "text/plain" },
  {
    sourceType: "xlsx",
    ext: /\.xlsx$/i,
    mime: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  },
];

export function uploadFormat(name: string): { sourceType: SourceType; mime: string } | null {
  const match = UPLOAD_FORMATS.find((format) => format.ext.test(name));
  return match ? { sourceType: match.sourceType, mime: match.mime } : null;
}

// 文件后缀决定格式徽章底色，视觉上区分五种格式。
const FORMAT_BADGES: Record<SourceType, { label: string; tone: string }> = {
  pdf: { label: "PDF", tone: "bg-danger-soft text-danger" },
  docx: { label: "DOCX", tone: "bg-info-soft text-info" },
  md: { label: "MD", tone: "bg-success-soft text-success" },
  txt: { label: "TXT", tone: "bg-surface-sunken text-ink-muted" },
  xlsx: { label: "XLSX", tone: "bg-warning-soft text-warning" },
};

export function formatBadge(sourceType: SourceType) {
  return FORMAT_BADGES[sourceType] ?? FORMAT_BADGES.pdf;
}

export function validateFile(file: Pick<File, "name" | "size" | "type">): string | null {
  const format = uploadFormat(file.name);
  // 文本格式可小到 1 字节（如「# A」）；二进制格式由存储层魔数保证最小长度。
  const minSize = format?.sourceType === "md" || format?.sourceType === "txt" ? 1 : 5;
  if (!format || /[/\\\u0000-\u001f\u007f]/.test(file.name)
    || file.name.length > 200 || (file.type && file.type !== format.mime) || file.size < minSize) {
    return "请选择有效的 PDF、DOCX、Markdown、纯文本或 Excel 文件。";
  }
  return file.size > MAX_UPLOAD_BYTES ? "单个文件不能超过 100 MB。" : null;
}

export function formatSize(bytes: number) {
  return bytes >= 1024 * 1024 ? `${(bytes / 1024 / 1024).toFixed(1)} MB`
    : bytes >= 1024 ? `${(bytes / 1024).toFixed(1)} KB` : `${bytes} B`;
}

export function statusLabel(status: DocumentStatus, pending: boolean) {
  if (status === "deleted") return pending ? "已停用 · 待清理" : "已删除";
  return "已保存";
}

// 解析徽章配色：沿用同一基础样式，仅按状态调色。
export function parseTone(status: ParseStatus | null) {
  if (status === null || status === "cancelled") return "parse-idle";
  if (status === "queued" || status === "running") return "parse-active";
  if (status === "partial" || status === "no_text") return "parse-warn";
  if (status === "failed") return "parse-failed";
  return "parse-ok";
}

// 未解析或上次失败的资料才需要列表内发起解析。
export function canStartParse(status: ParseStatus | null) {
  return status === null || status === "failed";
}

// 无正文给出扫描件提示；解析失败则透出具体原因（按 errorCode 映射，超页数时带实际页数）。其余状态不提示。
export function parseHint(status: ParseStatus | null, errorCode: ParseErrorCode | null = null, pages = 0) {
  if (status === "no_text") return "可能是扫描件，暂不支持提取文字，无法用于提问。";
  return status === "failed" ? parseErrorReason(errorCode, pages) : null;
}

export function uploadNotice(result: { duplicate?: boolean; duplicateCleanupPending?: boolean }) {
  if (result.duplicateCleanupPending) return "这份资料已存在；本次上传副本清理待处理，已有资料不受影响。";
  return result.duplicate ? "这份资料已存在，没有重复保存。" : "上传成功，资料已保存（默认私有）。可手动触发解析，或显式发布给部门。";
}

type ApiError = { error?: { code?: string; message?: string } };
type AuthMePayload = ApiError & {
  provider?: AuthProviderName;
  actor?: ActorContext | null;
  departments?: DepartmentNode[];
  mockUsers?: DirectoryUser[];
};

type SortKey = "filename" | "size" | "createdAt" | "status";
type SortDir = "asc" | "desc";
const PAGE_SIZE = 20;

const CLASS_LABEL: Record<DocumentClassification, string> = {
  internal: "内部（internal）",
  confidential: "保密（confidential）",
  restricted: "严格受限（restricted · 禁止外发）",
};

function parseToneClass(status: ParseStatus | null) {
  const tone = parseTone(status);
  if (tone === "parse-failed") return "bg-danger-soft text-danger";
  if (tone === "parse-warn") return "bg-warning-soft text-warning";
  if (tone === "parse-active") return "bg-info-soft text-info";
  if (tone === "parse-ok") return "bg-success-soft text-success";
  return "bg-surface-sunken text-ink-muted";
}

// 外发开关的禁用原因：严格受限恒不可外发，未提取到正文的资料没有内容可外发。
export function externalLockReason(item: Pick<DocumentView, "classification" | "parseStatus">): string | null {
  if (item.classification === "restricted") return "严格受限的资料不允许外发。";
  if (item.parseStatus === "failed" || item.parseStatus === "no_text") return "未提取到正文的资料无需外发。";
  return null;
}

function compareDocuments(a: DocumentView, b: DocumentView, key: SortKey, dir: SortDir) {
  let result = 0;
  if (key === "filename") result = a.filename.localeCompare(b.filename, "zh-CN");
  else if (key === "size") result = a.sizeBytes - b.sizeBytes;
  else if (key === "status") result = statusLabel(a.status, a.cleanupPending).localeCompare(statusLabel(b.status, b.cleanupPending), "zh-CN");
  else result = new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime();
  return dir === "asc" ? result : -result;
}

async function fetchAuthMe(signal: AbortSignal) {
  const response = await fetch("/api/auth/me", { cache: "no-store", signal });
  const data = await response.json() as AuthMePayload;
  return { ok: response.ok, data };
}

async function fetchList(scope: DocumentListScope, signal: AbortSignal) {
  const response = await fetch(`/api/documents?scope=${scope}`, { cache: "no-store", signal });
  const data = await response.json() as ApiError & { documents?: DocumentView[] };
  return { ok: response.ok, status: response.status, data };
}

export function DocumentWorkspace({ initialUnavailable }: { initialUnavailable: boolean }) {
  const router = useRouter();
  const searchParams = useSearchParams();
  const [items, setItems] = useState<DocumentView[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [unavailable, setUnavailable] = useState(initialUnavailable);
  const [checking, setChecking] = useState(!initialUnavailable);
  const [authChecked, setAuthChecked] = useState(initialUnavailable);
  const [provider, setProvider] = useState<AuthProviderName | null>(null);
  const [actor, setActor] = useState<ActorContext | null>(null);
  const [departments, setDepartments] = useState<DepartmentNode[]>([]);
  const [mockUsers, setMockUsers] = useState<DirectoryUser[]>([]);
  const [scope, setScope] = useState<DocumentListScope>("all");
  const [upload, setUpload] = useState<{ name: string; percent: number } | null>(null);
  const [dragging, setDragging] = useState(false);
  const [uploadNoticeDismissed, setUploadNoticeDismissed] = useState(false);
  const [deleting, setDeleting] = useState<DocumentView | null>(null);
  const [busyDelete, setBusyDelete] = useState(false);
  const [publishing, setPublishing] = useState<DocumentView | null>(null);
  const [publishDept, setPublishDept] = useState("");
  const [publishClass, setPublishClass] = useState<DocumentClassification>("internal");
  const [busyShare, setBusyShare] = useState(false);
  const [parseBusyId, setParseBusyId] = useState<string | null>(null);
  const [typeBusyId, setTypeBusyId] = useState<string | null>(null);
  const [search, setSearch] = useState("");
  const [sortKey, setSortKey] = useState<SortKey>("createdAt");
  const [sortDir, setSortDir] = useState<SortDir>("desc");
  const [pageIndex, setPageIndex] = useState(1);
  const [preview, setPreview] = useState<{ document: DocumentView; page: number } | null>(null);
  // 用户关闭过来自 URL 的预览后记住该资料，避免列表轮询把它反复打开。
  const [dismissedUrlDoc, setDismissedUrlDoc] = useState<string | null>(null);
  const input = useRef<HTMLInputElement>(null);
  const xhr = useRef<XMLHttpRequest | null>(null);
  const uploadLock = useRef(false);

  const deptName = useCallback((id: string | null | undefined) => {
    if (!id) return "";
    return departments.find((dept) => dept.id === id)?.name ?? id;
  }, [departments]);

  const applyList = useCallback(({ ok, status, data }: Awaited<ReturnType<typeof fetchList>>) => {
    if (status === 401) {
      setActor(null);
      setLoaded(false);
      setItems([]);
      toast.error("登录状态已失效，请重新登录。");
      router.replace("/login");
      return;
    }
    if (!ok || !Array.isArray(data.documents)) {
      setUnavailable(data.error?.code === "not_configured");
      setLoaded(false);
      setItems([]);
      toast.error(data.error?.message ?? "资料列表暂不可用，请稍后重试。");
      return;
    }
    setItems(data.documents);
    setLoaded(true);
    setUnavailable(false);
  }, [router]);

  const listFailed = useCallback(() => {
    setLoaded(false);
    setItems([]);
    toast.error("无法连接本地服务，请检查服务是否运行。");
  }, []);

  const loadAll = useCallback(async (targetScope: DocumentListScope = scope) => {
    setChecking(true);
    try {
      const me = await fetchAuthMe(AbortSignal.timeout(10000));
      setAuthChecked(true);
      if (!me.ok) {
        setUnavailable(me.data.error?.code === "not_configured");
        setActor(null);
        setLoaded(false);
        setItems([]);
        toast.error(me.data.error?.message ?? "服务暂不可用，请检查配置。");
        return;
      }
      setProvider(me.data.provider ?? null);
      setDepartments(me.data.departments ?? []);
      setMockUsers(me.data.mockUsers ?? []);
      const currentActor = me.data.actor ?? null;
      setActor(currentActor);
      setUnavailable(false);
      if (!currentActor) {
        setLoaded(false);
        setItems([]);
        router.replace("/login");
        return;
      }
      applyList(await fetchList(targetScope, AbortSignal.timeout(10000)));
    } catch {
      listFailed();
    } finally {
      setChecking(false);
    }
  }, [applyList, listFailed, scope, router]);

  useEffect(() => {
    const controller = new AbortController();
    if (!initialUnavailable) {
      void (async () => {
        try {
          const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(10000)]);
          const me = await fetchAuthMe(signal);
          if (controller.signal.aborted) return;
          setAuthChecked(true);
          if (!me.ok) {
            setUnavailable(me.data.error?.code === "not_configured");
            setLoaded(false);
            setItems([]);
            toast.error(me.data.error?.message ?? "服务暂不可用，请检查配置。");
            return;
          }
          setProvider(me.data.provider ?? null);
          setDepartments(me.data.departments ?? []);
          setMockUsers(me.data.mockUsers ?? []);
          const currentActor = me.data.actor ?? null;
          setActor(currentActor);
          setUnavailable(false);
          if (!currentActor) {
            setLoaded(false);
            setItems([]);
            router.replace("/login");
            return;
          }
          const result = await fetchList(scope, signal);
          if (!controller.signal.aborted) applyList(result);
        } catch {
          if (!controller.signal.aborted) listFailed();
        } finally {
          if (!controller.signal.aborted) setChecking(false);
        }
      })();
    }
    return () => {
      controller.abort();
      if (xhr.current) {
        xhr.current.onload = null;
        xhr.current.onerror = null;
        xhr.current.onabort = null;
        xhr.current.ontimeout = null;
        xhr.current.abort();
      }
    };
  }, [initialUnavailable, applyList, listFailed, scope, router]);

  // 列表内有任务在排队或解析时轮询刷新，全部结束后自动停止。
  const parsing = Boolean(actor) && items.some((item) => item.parseStatus === "queued" || item.parseStatus === "running");
  useEffect(() => {
    if (!parsing) return;
    const controller = new AbortController();
    const tick = async () => {
      try {
        const result = await fetchList(scope, AbortSignal.any([controller.signal, AbortSignal.timeout(10000)]));
        if (!controller.signal.aborted && result.ok && Array.isArray(result.data.documents)) setItems(result.data.documents);
      } catch { /* 保留上一次列表，下一轮再试 */ }
    };
    const timer = setInterval(() => void tick(), 2000);
    return () => { controller.abort(); clearInterval(timer); };
  }, [parsing, scope]);

  // 全局问答窗口点出处会带上 /?doc=<id>&page=<n>：列表就绪后就地打开对应资料页。
  // 预览直接由 URL 推导，避免在 effect 里同步 setState；用户关闭后再记住不再自动打开。
  const openDocParam = searchParams.get("doc");
  const urlPreview = useMemo(() => {
    if (!openDocParam || openDocParam === dismissedUrlDoc) return null;
    const item = items.find((entry) => entry.id === openDocParam);
    if (!item) return null;
    const page = Number(searchParams.get("page") ?? "1");
    return { document: item, page: Number.isInteger(page) && page >= 1 ? page : 1 };
  }, [openDocParam, searchParams, items, dismissedUrlDoc]);
  const shownPreview = preview ?? urlPreview;

  function closePreview() {
    setPreview(null);
    if (openDocParam) setDismissedUrlDoc(openDocParam);
  }

  async function quickSwitchMock(externalUserId: string) {
    if (!externalUserId) return;
    setChecking(true);
    try {
      const response = await fetch("/api/auth/mock/login", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ externalUserId }),
      });
      const data = await response.json() as ApiError;
      if (!response.ok) { toast.error(data.error?.message ?? "切换身份失败。"); return; }
      setPreview(null);
      await loadAll(scope);
    } catch {
      toast.error("切换身份失败，请重试。");
    } finally {
      setChecking(false);
    }
  }

  async function logout() {
    try {
      await fetch("/api/auth/logout", { method: "POST" });
    } finally {
      setActor(null);
      setItems([]);
      setLoaded(false);
      setPreview(null);
      toast.success("已退出登录。");
      router.replace("/login");
    }
  }

  function select(file: File | undefined) {
    if (!file || uploadLock.current) return;
    const invalid = validateFile(file);
    if (invalid) { toast.error(invalid); return; }
    const format = uploadFormat(file.name);
    if (!format) { toast.error("请选择有效的 PDF、DOCX、Markdown、纯文本或 Excel 文件。"); return; }
    if (unavailable || !loaded || !actor) {
      toast.error("请先登录且确保本地保存服务可用后再上传。");
      return;
    }
    if (!actor.canUpload) {
      toast.error("暂未开通资料上传权限，请联系平台或部门管理员配置。");
      return;
    }
    uploadLock.current = true;
    setUpload({ name: file.name, percent: 0 });
    const request = new XMLHttpRequest();
    xhr.current = request;
    request.open("POST", "/api/documents");
    request.setRequestHeader("Content-Type", format.mime);
    request.setRequestHeader("X-File-Name", encodeURIComponent(file.name.normalize("NFC")));
    request.timeout = 60000;
    request.upload.onprogress = (event) => {
      if (event.lengthComputable) setUpload({ name: file.name, percent: Math.round(event.loaded / event.total * 100) });
    };
    const finish = () => { uploadLock.current = false; setUpload(null); xhr.current = null; };
    request.onload = async () => {
      let data: ApiError & { duplicate?: boolean; duplicateCleanupPending?: boolean; document?: DocumentView };
      try { data = JSON.parse(request.responseText); } catch { finish(); toast.error("上传响应无效，请刷新列表确认结果。"); return; }
      finish();
      if (request.status >= 200 && request.status < 300 && data.document) {
        await loadAll(scope);
        toast.success(uploadNotice(data));
      } else {
        toast.error(data.error?.message ?? "上传未完成，请刷新列表确认后再试。");
      }
    };
    request.onerror = () => { finish(); toast.error("连接中断，请刷新列表确认是否已保存。"); };
    request.ontimeout = () => { finish(); toast.error("上传超时，请刷新列表确认是否已保存。"); };
    request.onabort = () => { finish(); toast.info("上传已取消；若已发送完成，请刷新列表确认保存结果。"); };
    request.send(file);
  }

  async function remove() {
    if (!deleting || busyDelete) return;
    setBusyDelete(true);
    try {
      const response = await fetch(`/api/documents/${deleting.id}`, {
        method: "DELETE", signal: AbortSignal.timeout(10000),
      });
      const data = await response.json() as ApiError & { cleanupPending?: boolean };
      if (!response.ok) { toast.error(data.error?.message ?? "删除未完成，请重试。"); return; }
      setDeleting(null);
      await loadAll(scope);
      toast.success(data.cleanupPending ? "资料已停用，不可读取；文件清理待重试。" : "资料已删除。");
    } catch {
      toast.error("连接中断，请刷新列表确认删除结果。");
    } finally {
      setBusyDelete(false);
    }
  }

  function openPublishDialog(item: DocumentView) {
    const allowedDepts = [...new Set([
      ...(actor?.managedDepartmentIds ?? []),
      ...(actor?.primaryDepartmentId ? [actor.primaryDepartmentId] : []),
    ])];
    setPublishDept(item.departmentId || allowedDepts[0] || actor?.primaryDepartmentId || "");
    setPublishClass(item.classification ?? "internal");
    setPublishing(item);
  }

  async function submitPublish() {
    if (!publishing || busyShare) return;
    setBusyShare(true);
    try {
      const response = await fetch(`/api/documents/${publishing.id}/publish`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          departmentId: publishDept,
          classification: publishClass,
        }),
      });
      const data = await response.json() as ApiError;
      if (!response.ok) { toast.error(data.error?.message ?? "发布未完成，请重试。"); return; }
      setPublishing(null);
      await loadAll(scope);
      toast.success(`已发布给「${deptName(publishDept)}」，本部门同事只读可见，部门管理员可管理。`);
    } catch {
      toast.error("连接中断，请刷新列表确认发布结果。");
    } finally {
      setBusyShare(false);
    }
  }

  async function revokeShare(item: DocumentView) {
    if (busyShare) return;
    setBusyShare(true);
    try {
      const response = await fetch(`/api/documents/${item.id}/revoke`, { method: "POST" });
      const data = await response.json() as ApiError;
      if (!response.ok) { toast.error(data.error?.message ?? "撤权未完成，请重试。"); return; }
      await loadAll(scope);
      toast.success(`已撤回「${item.filename}」的部门共享，其他成员即时不可见。`);
    } catch {
      toast.error("连接中断，请刷新列表确认撤权结果。");
    } finally {
      setBusyShare(false);
    }
  }

  // 独立的外发开关：不改变共享范围，只切换该资料能否参与大模型归纳。
  async function toggleExternal(item: DocumentView) {
    if (busyShare) return;
    setBusyShare(true);
    const next = !item.externalAllowed;
    try {
      const response = await fetch(`/api/documents/${item.id}/external`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ externalAllowed: next }),
      });
      const data = await response.json() as ApiError;
      if (!response.ok) { toast.error(data.error?.message ?? "外发设置未保存，请重试。"); return; }
      await loadAll(scope);
      toast.success(next
        ? `已允许「${item.filename}」外发，问答可调用大模型归纳。`
        : `已禁止「${item.filename}」外发，问答只用本地切片匹配。`);
    } catch {
      toast.error("连接中断，请刷新列表确认外发设置。");
    } finally {
      setBusyShare(false);
    }
  }

  async function startParse(item: DocumentView) {
    if (parseBusyId) return;
    setParseBusyId(item.id);
    try {
      const response = await fetch(`/api/documents/${item.id}/parse`, {
        method: "POST", signal: AbortSignal.timeout(10000),
      });
      const data = await response.json() as ApiError;
      if (!response.ok) { toast.error(data.error?.message ?? "解析请求未完成，请重试。"); return; }
      await loadAll(scope);
      toast.success("已提交解析，可在列表中查看进度。");
    } catch {
      toast.error("连接中断，请刷新列表确认解析状态。");
    } finally {
      setParseBusyId(null);
    }
  }

  async function changeType(item: DocumentView, type: string) {
    if (!type || typeBusyId) return;
    setTypeBusyId(item.id);
    try {
      const response = await fetch(`/api/documents/${item.id}`, {
        method: "PATCH", signal: AbortSignal.timeout(10000),
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ documentType: type }),
      });
      const data = await response.json() as ApiError & { document?: DocumentView };
      if (!response.ok || !data.document) { toast.error(data.error?.message ?? "类型修正未完成，请重试。"); return; }
      const updated = data.document;
      setItems((previous) => previous.map((entry) => entry.id === item.id ? { ...entry, documentType: updated.documentType } : entry));
      toast.success("资料类型已更新。");
    } catch {
      toast.error("连接中断，请刷新列表确认类型是否已更新。");
    } finally {
      setTypeBusyId(null);
    }
  }

  function toggleSort(key: SortKey) {
    setPageIndex(1);
    if (sortKey === key) setSortDir((current) => (current === "asc" ? "desc" : "asc"));
    else { setSortKey(key); setSortDir(key === "createdAt" ? "desc" : "asc"); }
  }

  const canAccessPermissions = Boolean(actor && (actor.isPlatformAdmin || actor.delegatableDepartmentIds.length > 0));
  const publishableDeptIds = [...new Set([
    ...(actor?.managedDepartmentIds ?? []),
    ...(actor?.primaryDepartmentId ? [actor.primaryDepartmentId] : []),
  ])];
  const publishDeptItems = publishableDeptIds.map((id) => ({ value: id, label: deptName(id) }));
  const typeItems = [{ value: "", label: "未分类" }, ...DOCUMENT_TYPES.map((type) => ({ value: type, label: type }))];
  const uploadDisabled = Boolean(upload) || Boolean(actor && !actor.canUpload);
  const filtered = items.filter((item) => item.filename.toLocaleLowerCase().includes(search.toLocaleLowerCase()));
  const sorted = [...filtered].sort((a, b) => compareDocuments(a, b, sortKey, sortDir));
  const totalPages = Math.max(1, Math.ceil(sorted.length / PAGE_SIZE));
  const safePage = Math.min(pageIndex, totalPages);
  const shown = sorted.slice((safePage - 1) * PAGE_SIZE, safePage * PAGE_SIZE);
  const rangeStart = sorted.length ? (safePage - 1) * PAGE_SIZE + 1 : 0;
  const rangeEnd = (safePage - 1) * PAGE_SIZE + shown.length;
  const count = loaded ? String(items.filter((item) => item.status !== "deleted").length).padStart(2, "0") : "--";
  const userMeta = actor
    ? `${deptName(actor.primaryDepartmentId)}${actor.isPlatformAdmin ? " · 平台管理员" : actor.deptAdminScopes.length ? " · 部门管理员" : ""}`
    : "";

  const sortButton = (column: SortKey, label: string) => (
    <Button type="button" variant="ghost" size="xs"
      className={cn("-ml-2 text-ink-muted", sortKey === column && "text-ink")}
      onClick={() => toggleSort(column)}>
      {label}
      <span aria-hidden="true">{sortKey === column ? (sortDir === "asc" ? "▲" : "▼") : "↕"}</span>
    </Button>
  );

  const activeMockUsers = mockUsers.filter((u) => u.status === "active");
  const mockSwitcher = actor && provider === "mock" && activeMockUsers.length ? (
    <Select
      items={activeMockUsers.map((u) => ({ value: u.externalUserId, label: `切换：${u.displayName}（${deptName(u.primaryDepartmentId)}）` }))}
      value={actor.externalUserId}
      disabled={checking}
      onValueChange={(value) => void quickSwitchMock(value as string)}
    >
      <SelectTrigger size="sm" aria-label="快速切换测试账号" className="min-w-[180px]">
        <SelectValue />
      </SelectTrigger>
      <SelectContent>
        {activeMockUsers.map((u) => (
          <SelectItem key={u.userKey} value={u.externalUserId}>
            切换：{u.displayName}（{deptName(u.primaryDepartmentId)}）
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  ) : null;

  return (
    <AppShell
      active="documents"
      breadcrumb="资料库"
      user={actor ? { name: actor.displayName, meta: userMeta } : null}
      showPermissions={canAccessPermissions}
      showBusiness={Boolean(actor?.isPlatformAdmin)}
      topbarExtra={mockSwitcher}
      onLogout={() => void logout()}
    >
      <main className="flex flex-col gap-6">
        <section className="flex flex-wrap items-end justify-between gap-6" aria-labelledby="project-title">
          <div>
            <p className="font-mono text-[11px] font-semibold tracking-[0.16em] text-primary uppercase">Knowledge / 资料管理</p>
            <h1 id="project-title" className="mt-2 text-2xl font-bold tracking-tight">资料库<span className="text-primary">.</span></h1>
            <p className="mt-1 max-w-[76ch] text-sm text-ink-muted">从一份 PDF、Word、Markdown、纯文本或 Excel 开始，按部门权限安全整理、共享与问答。</p>
          </div>
          <div className="flex flex-col items-end">
            <strong className="font-mono text-3xl leading-none tracking-tight text-ink">{count}</strong>
            <span className="text-xs text-ink-muted">可见资料</span>
          </div>
        </section>

        <nav className="flex flex-wrap gap-2" aria-label="功能流程">
          {[["01", "身份登录与上传"], ["02", "解析、预览与发布"], ["03", "受控提问与引用"]].map(([index, label]) => (
            <span key={index} className="inline-flex items-center gap-2 rounded-full border border-border bg-card px-3 py-1 text-xs text-ink-muted">
              <span className="font-mono text-[11px] font-semibold text-primary">{index}</span>{label}
            </span>
          ))}
        </nav>

        {unavailable ? (
          <Alert className="max-w-[760px]">
            <AlertTitle>本地保存尚未配置</AlertTitle>
            <AlertDescription>
              请检查专用数据库和文件加密密钥配置，配置有效后才能保存资料。
              <a href="#configuration" className="ml-1 font-medium">查看配置说明</a>
            </AlertDescription>
          </Alert>
        ) : null}

        {!unavailable && authChecked && !actor ? (
          <Alert className="max-w-[760px]">
            <AlertTitle>请先登录企业身份</AlertTitle>
            <AlertDescription>
              {provider === "feishu"
                ? "请使用飞书账号登录后查看、上传或提问有权访问的资料。"
                : "当前处于隔离测试身份源，请前往登录页选择测试角色（平台管理员 / 部门管理员 / 员工）开始体验。"}
              <Link href="/login" className="ml-1 font-medium">前往登录</Link>
            </AlertDescription>
          </Alert>
        ) : null}

        {actor && !actor.canUpload && !uploadNoticeDismissed ? (
          <Alert className="border-info/30 bg-info-soft text-info">
            <Info aria-hidden="true" />
            <AlertTitle>当前账号未开通资料上传权限</AlertTitle>
            <AlertDescription className="text-info/80">
              你仍可浏览、下载和提问已授权给你的部门资料；如需上传，请联系平台管理员或获授权的部门管理员开通。
              {canAccessPermissions ? <Link href="/admin/permissions" className="ml-1 font-medium">前往权限配置</Link> : <Link href="/login" className="ml-1 font-medium">切换账号</Link>}
            </AlertDescription>
            <AlertAction>
              <Button variant="ghost" size="icon-sm" className="text-info hover:bg-info/10 hover:text-info"
                aria-label="关闭提示" onClick={() => setUploadNoticeDismissed(true)}>
                <X />
              </Button>
            </AlertAction>
          </Alert>
        ) : null}

        <p className="text-sm text-ink-muted">先把资料传上来（PDF / Word / Markdown / 纯文本 / Excel，默认私有），手动触发解析后即可提问，也可显式发布给本部门共享。</p>

        <section
          className={cn("flex flex-wrap items-center gap-4 rounded-xl border border-dashed border-line-strong bg-card p-5 transition-colors",
            dragging && "border-primary bg-primary-soft",
            actor && !actor.canUpload && "opacity-70")}
          aria-labelledby="upload-title"
          onDragOver={(event) => { event.preventDefault(); if (!uploadDisabled) setDragging(true); }}
          onDragLeave={() => setDragging(false)}
          onDrop={(event) => {
            event.preventDefault(); setDragging(false);
            if (event.dataTransfer.files.length > 1) { toast.error("请一次上传一份资料。"); return; }
            select(event.dataTransfer.files[0]);
          }}>
          <span className="grid size-11 shrink-0 place-items-center rounded-lg bg-primary-soft text-primary" aria-hidden="true"><Upload /></span>
          <div className="flex min-w-[220px] flex-1 flex-col gap-0.5">
            <h2 id="upload-title" className="text-[15px] font-semibold">上传资料</h2>
            <p className="text-sm text-ink-muted">{actor && !actor.canUpload ? "暂未开通上传权限，仅已配置人员可上传资料" : "拖拽文件到这里，或从电脑中选择"}</p>
            <span className="text-xs text-subtle">支持 PDF / Word / Markdown / 纯文本 / Excel · 单个文件不超过 100 MB · 上传默认私有，发布后才对部门共享</span>
          </div>
          <input ref={input} id="document-input" className="sr-only" type="file"
            accept=".pdf,.docx,.md,.txt,.xlsx,application/pdf,application/vnd.openxmlformats-officedocument.wordprocessingml.document,text/markdown,text/plain,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
            aria-label="选择资料文件" disabled={uploadDisabled}
            onChange={(event) => { select(event.target.files?.[0]); event.target.value = ""; }} />
          <Button disabled={uploadDisabled} onClick={() => input.current?.click()}>
            选择文件 <span aria-hidden="true">↗</span>
          </Button>
        </section>

        {upload ? (
          <div className="flex items-center gap-3 rounded-lg border border-border bg-card px-4 py-3" role="status">
            <span className="text-sm text-ink-muted">{upload.name} · {upload.percent === 100 ? "正在保存，请稍候" : `上传中 ${upload.percent}%`}</span>
            <Progress value={upload.percent} className="flex-1" />
            <Button variant="outline" size="sm" onClick={() => xhr.current?.abort()}>取消上传</Button>
          </div>
        ) : null}

        <Card aria-labelledby="list-title">
          <CardHeader className="flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
            <div className="flex flex-wrap items-center gap-3">
              <CardTitle id="list-title" className="text-base">资料列表 <span className="ml-1 text-sm font-normal text-ink-muted">{loaded ? items.length : "--"}</span></CardTitle>
              <div className="inline-flex items-center gap-0.5 rounded-lg bg-muted p-0.5" role="tablist" aria-label="资料归属筛选">
                {([["all", "全部可见"], ["mine", "我的资料"], ["department", "部门资料"]] as const).map(([key, label]) => (
                  <Button
                    key={key}
                    type="button"
                    role="tab"
                    aria-selected={scope === key}
                    variant="ghost"
                    size="sm"
                    className={cn("text-ink-muted hover:bg-transparent", scope === key && "bg-background text-ink shadow-sm hover:bg-background")}
                    onClick={() => { setScope(key); setPageIndex(1); }}
                  >
                    {label}
                  </Button>
                ))}
              </div>
            </div>
            <div className="flex items-center gap-2">
              <Input type="search" className="w-[180px]" aria-label="搜索文件名" placeholder="搜索文件名" value={search} onChange={(event) => { setSearch(event.target.value); setPageIndex(1); }} />
              <Button variant="outline" size="sm" onClick={() => void loadAll(scope)} disabled={checking || Boolean(upload)}>
                {checking ? "检查中…" : "重新检查"}
              </Button>
            </div>
          </CardHeader>
          <CardContent className="px-0">
            {loaded && shown.length ? (
              <>
                <div className="flex items-center justify-between px-4 pb-2 text-xs text-ink-muted">
                  <span>共 <strong className="text-ink">{sorted.length}</strong> 份{search ? " · 已筛选" : ""}，当前显示第 <strong className="text-ink">{rangeStart}–{rangeEnd}</strong> 条</span>
                  <span>按表头排序</span>
                </div>
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead className="pl-4" aria-sort={sortKey === "filename" ? (sortDir === "asc" ? "ascending" : "descending") : "none"}>{sortButton("filename", "文件名")}</TableHead>
                      <TableHead>共享范围</TableHead>
                      <TableHead>类型</TableHead>
                      <TableHead aria-sort={sortKey === "size" ? (sortDir === "asc" ? "ascending" : "descending") : "none"}>{sortButton("size", "大小")}</TableHead>
                      <TableHead aria-sort={sortKey === "createdAt" ? (sortDir === "asc" ? "ascending" : "descending") : "none"}>{sortButton("createdAt", "上传时间")}</TableHead>
                      <TableHead aria-sort={sortKey === "status" ? (sortDir === "asc" ? "ascending" : "descending") : "none"}>{sortButton("status", "资料状态")}</TableHead>
                      <TableHead>解析</TableHead>
                      <TableHead className="pr-4">操作</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {shown.map((item) => {
                      const manageable = Boolean(item.canManage);
                      const hint = parseHint(item.parseStatus, item.parseError, item.parseTotal);
                      const badge = formatBadge(item.sourceType);
                      const unit = unitLabel(item.sourceType);
                      return (
                        <TableRow key={item.id}>
                          <TableCell className="pl-4 align-top">
                            <div className="flex items-center gap-2">
                              <span className={cn("rounded px-1.5 py-0.5 font-mono text-[10px] font-bold", badge.tone)}>{badge.label}</span>
                              <span className="max-w-[280px] truncate font-medium" title={item.filename}>{item.filename}</span>
                            </div>
                          </TableCell>
                          <TableCell className="align-top">
                            <Badge variant="secondary" className={cn(item.shareScope === "department" ? "bg-info-soft text-info" : "bg-surface-sunken text-ink-muted")}>
                              {item.shareScope === "department" ? `部门 · ${deptName(item.departmentId)}` : "私有"}
                            </Badge>
                            <div className="mt-1 text-xs text-ink-muted">{item.externalAllowed && item.classification !== "restricted" ? "已批准外发" : "仅本地处理"}</div>
                          </TableCell>
                          <TableCell className="align-top">
                            {item.status !== "deleted" && manageable ? (
                              <Select items={typeItems} value={item.documentType ?? ""}
                                disabled={typeBusyId !== null || Boolean(upload)}
                                onValueChange={(value) => void changeType(item, value as string)}>
                                <SelectTrigger size="sm" className="min-w-[130px]" aria-label={`设置「${item.filename}」的资料类型`}>
                                  <SelectValue />
                                </SelectTrigger>
                                <SelectContent>
                                  <SelectItem value="" disabled>未分类</SelectItem>
                                  {DOCUMENT_TYPES.map((type) => <SelectItem key={type} value={type}>{type}</SelectItem>)}
                                </SelectContent>
                              </Select>
                            ) : <Badge variant="secondary" className="bg-surface-sunken text-ink-muted">{item.documentType ?? "未分类"}</Badge>}
                          </TableCell>
                          <TableCell className="align-top text-ink-muted">{formatSize(item.sizeBytes)}</TableCell>
                          <TableCell className="align-top text-ink-muted">{new Date(item.createdAt).toLocaleString("zh-CN", { hour12: false })}</TableCell>
                          <TableCell className="align-top">
                            <Badge variant="secondary" className={cn(item.status === "deleted" ? "bg-warning-soft text-warning" : "bg-success-soft text-success")}>
                              {statusLabel(item.status, item.cleanupPending)}
                            </Badge>
                          </TableCell>
                          <TableCell className="align-top">
                            {item.parseStatus === "running" || item.parseStatus === "queued" ? (
                              <div className="flex w-[160px] flex-col gap-1">
                                <Badge variant="secondary" className={parseToneClass(item.parseStatus)}>
                                  {item.parseTotal > 0 ? `${parseLabel(item.parseStatus)} · ${item.parseProgress}/${item.parseTotal} ${unit.count}` : parseLabel(item.parseStatus)}
                                </Badge>
                                {item.parseTotal > 0 ? <Progress value={Math.round(item.parseProgress / item.parseTotal * 100)} /> : null}
                              </div>
                            ) : (
                              <>
                                <Badge variant="secondary" className={parseToneClass(item.parseStatus)}>{parseLabel(item.parseStatus)}</Badge>
                                {hint ? <p className="mt-1 max-w-[220px] text-xs text-ink-muted">{hint}</p> : null}
                              </>
                            )}
                          </TableCell>
                          <TableCell className="pr-4 align-top">
                            <div className="flex items-center gap-1">
                              {item.status !== "deleted" ? (
                                <Button variant="outline" size="sm" nativeButton={false} render={<a href={`/api/documents/${item.id}/file`} />}>
                                  <Download />下载
                                </Button>
                              ) : null}
                              {item.status !== "deleted" ? (
                                <Button variant="outline" size="sm" onClick={() => setPreview({ document: item, page: 1 })}>解析与预览</Button>
                              ) : null}
                              {item.status !== "deleted" && manageable ? (
                                <DropdownMenuMore
                                  filename={item.filename}
                                  canParse={canStartParse(item.parseStatus)}
                                  parseBusy={parseBusyId !== null || Boolean(upload)}
                                  parseLabel={parseBusyId === item.id ? "提交中…" : "开始解析"}
                                  onParse={() => void startParse(item)}
                                  shared={item.shareScope === "department"}
                                  shareBusy={busyShare || Boolean(upload)}
                                  onPublish={() => openPublishDialog(item)}
                                  onRevoke={() => void revokeShare(item)}
                                  externalAllowed={Boolean(item.externalAllowed)}
                                  externalBusy={busyShare || Boolean(upload)}
                                  externalLocked={externalLockReason(item)}
                                  onToggleExternal={() => void toggleExternal(item)}
                                  cleanupPending={item.cleanupPending}
                                  deleteBusy={Boolean(upload) || busyDelete}
                                  onDelete={() => setDeleting(item)}
                                />
                              ) : null}
                            </div>
                          </TableCell>
                        </TableRow>
                      );
                    })}
                  </TableBody>
                </Table>
                {totalPages > 1 ? (
                  <div className="flex items-center justify-between px-4 pt-3 text-xs text-ink-muted">
                    <span>第 <strong className="text-ink">{safePage}</strong> / {totalPages} 页 · 每页 {PAGE_SIZE} 条</span>
                    <div className="flex items-center gap-2">
                      <Button variant="outline" size="sm" disabled={safePage <= 1} onClick={() => setPageIndex(safePage - 1)}>上一页</Button>
                      <Button variant="outline" size="sm" disabled={safePage >= totalPages} onClick={() => setPageIndex(safePage + 1)}>下一页</Button>
                    </div>
                  </div>
                ) : null}
              </>
            ) : !loaded && checking ? (
              <div className="flex flex-col gap-3 px-4 py-4" aria-hidden="true">
                <Skeleton className="h-5 w-40" />
                <Skeleton className="h-5 w-80" />
                <Skeleton className="h-5 w-60" />
                <Skeleton className="h-5 w-80" />
              </div>
            ) : (
              <Empty className="border-0">
                <EmptyHeader>
                  <EmptyMedia variant="icon"><Inbox /></EmptyMedia>
                  <EmptyTitle>{!loaded ? "资料尚未加载" : search ? "没有匹配的资料" : "还没有资料"}</EmptyTitle>
                  <EmptyDescription>
                    {!loaded
                      ? (actor ? "连接本地保存服务后，你的资料会显示在这里。" : "请先登录企业身份，再查看你有权访问的资料。")
                      : search
                        ? "换个文件名试试。"
                        : actor?.isPlatformAdmin && !actor.canUpload
                          ? "平台管理员默认不查看部门业务正文，可前往「权限配置」分配上传权与部门管理员。"
                          : "上传第一份资料，或等待部门管理员发布部门资料。"}
                  </EmptyDescription>
                </EmptyHeader>
              </Empty>
            )}
            <p className="px-4 pt-3 text-xs text-ink-muted">按表头可排序，分页展示；上传成功仅代表已保存；解析需手动触发，解析完成后即可提问。</p>
          </CardContent>
        </Card>

        <details className="rounded-xl border border-border bg-card p-4" id="configuration">
          <summary className="cursor-pointer text-sm font-medium">本地保存需要哪些配置？</summary>
          <p className="mt-2 text-sm text-ink-muted">需要专用 PostgreSQL 数据库、获准安装的 pg 驱动、仓库外文件目录，以及服务端文件加密密钥。详细步骤见项目 README。</p>
          <p className="mt-1 text-sm text-ink-muted">服务不会自动建库或执行迁移。配置缺失时不保存文件，不调用外部 AI，也不会用示例资料代替真实结果。</p>
        </details>

        {shownPreview ? (
          <DocumentPreview
            key={`${shownPreview.document.id}-${shownPreview.page}`}
            document={shownPreview.document}
            initialPage={shownPreview.page}
            onClose={closePreview}
          />
        ) : null}

        <Dialog open={Boolean(publishing)} onOpenChange={(open) => { if (!open && !busyShare) setPublishing(null); }}>
          <DialogContent>
            <DialogHeader>
              <p className="font-mono text-[11px] font-semibold tracking-[0.16em] text-primary uppercase">部门资料共享</p>
              <DialogTitle>发布给部门</DialogTitle>
            </DialogHeader>
            <p className="truncate text-sm font-medium text-ink">{publishing?.filename}</p>
            <div className="flex flex-col gap-3">
              <div className="flex flex-col gap-2">
                <Label htmlFor="publish-dept">目标部门</Label>
                <Select items={publishDeptItems} value={publishDept} onValueChange={(value) => setPublishDept(value as string)}>
                  <SelectTrigger id="publish-dept" className="w-full"><SelectValue /></SelectTrigger>
                  <SelectContent>
                    {publishableDeptIds.map((deptId) => (
                      <SelectItem key={deptId} value={deptId}>{deptName(deptId)}</SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
              <div className="flex flex-col gap-2">
                <Label htmlFor="publish-class">密级分类</Label>
                <Select
                  items={(Object.keys(CLASS_LABEL) as DocumentClassification[]).map((value) => ({ value, label: CLASS_LABEL[value] }))}
                  value={publishClass}
                  onValueChange={(value) => setPublishClass(value as DocumentClassification)}
                >
                  <SelectTrigger id="publish-class" className="w-full"><SelectValue /></SelectTrigger>
                  <SelectContent>
                    {(Object.keys(CLASS_LABEL) as DocumentClassification[]).map((value) => (
                      <SelectItem key={value} value={value}>{CLASS_LABEL[value]}</SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
            </div>
            <DialogFooter>
              <Button variant="outline" disabled={busyShare} onClick={() => setPublishing(null)}>取消</Button>
              <Button disabled={busyShare || !publishDept} onClick={() => void submitPublish()}>{busyShare ? "发布中…" : "确认发布"}</Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>

        <Dialog open={Boolean(deleting)} onOpenChange={(open) => { if (!open && !busyDelete) setDeleting(null); }}>
          <DialogContent>
            <DialogHeader>
              <p className="font-mono text-[11px] font-semibold tracking-[0.16em] text-primary uppercase">资料管理</p>
              <DialogTitle>{deleting?.cleanupPending ? "重试文件清理？" : "删除这份资料？"}</DialogTitle>
            </DialogHeader>
            <p className="truncate text-sm font-medium text-ink">{deleting?.filename}</p>
            <p className="text-sm text-ink-muted">删除后资料立即不可访问。文件清理失败时可以重试。</p>
            <DialogFooter>
              <Button variant="outline" disabled={busyDelete} onClick={() => setDeleting(null)}>取消</Button>
              <Button variant="destructive" disabled={busyDelete} onClick={() => void remove()}>{busyDelete ? "处理中…" : "确认删除"}</Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      </main>
    </AppShell>
  );
}

// 行内「更多」菜单：解析、发布/撤权、外发开关、删除四类操作。
function DropdownMenuMore({
  filename, canParse, parseBusy, parseLabel: parseText, onParse,
  shared, shareBusy, onPublish, onRevoke,
  externalAllowed, externalBusy, externalLocked, onToggleExternal,
  cleanupPending, deleteBusy, onDelete,
}: {
  filename: string;
  canParse: boolean;
  parseBusy: boolean;
  parseLabel: string;
  onParse: () => void;
  shared: boolean;
  shareBusy: boolean;
  onPublish: () => void;
  onRevoke: () => void;
  externalAllowed: boolean;
  externalBusy: boolean;
  externalLocked: string | null;
  onToggleExternal: () => void;
  cleanupPending: boolean;
  deleteBusy: boolean;
  onDelete: () => void;
}) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger render={<Button variant="ghost" size="sm" aria-label={`更多操作：${filename}`} />}>
        更多 <MoreHorizontal />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        <DropdownMenuGroup>
          {canParse ? (
            <DropdownMenuItem disabled={parseBusy} onClick={onParse}>
              {parseBusy ? <Loader2 className="animate-spin" /> : null}{parseText}
            </DropdownMenuItem>
          ) : null}
          {shared ? (
            <DropdownMenuItem disabled={shareBusy} onClick={onRevoke}>撤回共享</DropdownMenuItem>
          ) : (
            <DropdownMenuItem disabled={shareBusy} onClick={onPublish}>发布给部门</DropdownMenuItem>
          )}
          <DropdownMenuItem disabled={externalBusy || externalLocked !== null} title={externalLocked ?? undefined}
            onClick={onToggleExternal}>
            {externalAllowed ? "禁止外发到外部大模型" : "允许外发到外部大模型"}
          </DropdownMenuItem>
          <DropdownMenuItem variant="destructive" disabled={deleteBusy} onClick={onDelete}>
            {cleanupPending ? "重试清理" : "删除"}
          </DropdownMenuItem>
        </DropdownMenuGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
