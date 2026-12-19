"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import dynamic from "next/dynamic";
import { useRouter } from "next/navigation";
import type { ActorContext, AuthProviderName, DepartmentNode, DirectoryUser } from "../../modules/auth/types";
import type { DocumentClassification, DocumentListScope, DocumentStatus, DocumentView } from "../../modules/documents/types";
import { DOCUMENT_TYPES } from "../../modules/documents/taxonomy";
import type { ParseErrorCode, ParseStatus } from "../../modules/parsing/types";
import { parseLabel, parseErrorReason } from "../../modules/parsing/labels";
import { MAX_PDF_BYTES } from "../../modules/documents/errors";
import { QuestionPanel, type Citation } from "./qa-panel";
import { AppShell } from "../shell/app-shell";
import { toast } from "../ui/toast";
import { InboxIcon, MoreIcon, UploadIcon } from "../ui/icons";

const DocumentPreview = dynamic(() => import("./preview").then((module) => module.DocumentPreview), { ssr: false });

export function validateFile(file: Pick<File, "name" | "size" | "type">): string | null {
  if (!/\.pdf$/i.test(file.name) || /[/\\\u0000-\u001f\u007f]/.test(file.name)
    || file.name.length > 200 || (file.type && file.type !== "application/pdf") || file.size < 5) {
    return "请选择有效的 PDF 文件。";
  }
  return file.size > MAX_PDF_BYTES ? "单个 PDF 不能超过 100 MB。" : null;
}

export function formatSize(bytes: number) {
  return bytes >= 1024 * 1024 ? `${(bytes / 1024 / 1024).toFixed(1)} MB`
    : bytes >= 1024 ? `${(bytes / 1024).toFixed(1)} KB` : `${bytes} B`;
}

export function statusLabel(status: DocumentStatus, pending: boolean) {
  if (status === "deleted") return pending ? "已停用 · 待清理" : "已删除";
  return "已保存";
}

// 解析徽章配色：沿用 status-badge 基础样式，仅按状态调色。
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

function compareDocuments(a: DocumentView, b: DocumentView, key: SortKey, dir: SortDir) {
  let result = 0;
  if (key === "filename") result = a.filename.localeCompare(b.filename, "zh-CN");
  else if (key === "size") result = a.sizeBytes - b.sizeBytes;
  else if (key === "status") result = statusLabel(a.status, a.cleanupPending).localeCompare(statusLabel(b.status, b.cleanupPending), "zh-CN");
  else result = new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime();
  return dir === "asc" ? result : -result;
}

function closeRowMenu(target: HTMLElement) {
  target.closest("details")?.removeAttribute("open");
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
  const [deleting, setDeleting] = useState<DocumentView | null>(null);
  const [busyDelete, setBusyDelete] = useState(false);
  const [publishing, setPublishing] = useState<DocumentView | null>(null);
  const [publishDept, setPublishDept] = useState("");
  const [publishClass, setPublishClass] = useState<DocumentClassification>("internal");
  const [publishExternal, setPublishExternal] = useState(false);
  const [busyShare, setBusyShare] = useState(false);
  const [parseBusyId, setParseBusyId] = useState<string | null>(null);
  const [typeBusyId, setTypeBusyId] = useState<string | null>(null);
  const [search, setSearch] = useState("");
  const [sortKey, setSortKey] = useState<SortKey>("createdAt");
  const [sortDir, setSortDir] = useState<SortDir>("desc");
  const [pageIndex, setPageIndex] = useState(1);
  const [preview, setPreview] = useState<{ document: DocumentView; page: number } | null>(null);
  const [crossQuestion, setCrossQuestion] = useState("");
  const input = useRef<HTMLInputElement>(null);
  const xhr = useRef<XMLHttpRequest | null>(null);
  const uploadLock = useRef(false);
  const dialog = useRef<HTMLDialogElement>(null);
  const publishDialog = useRef<HTMLDialogElement>(null);

  const deptName = useCallback((id: string | null | undefined) => {
    if (!id) return "";
    return departments.find((dept) => dept.id === id)?.name ?? id;
  }, [departments]);

  const applyList = useCallback(({ ok, status, data }: Awaited<ReturnType<typeof fetchList>>) => {
    if (status === 401) {
      setActor(null);
      setLoaded(false);
      setItems([]);
      toast("登录状态已失效，请重新登录。", "error");
      router.replace("/login");
      return;
    }
    if (!ok || !Array.isArray(data.documents)) {
      setUnavailable(data.error?.code === "not_configured");
      setLoaded(false);
      setItems([]);
      toast(data.error?.message ?? "资料列表暂不可用，请稍后重试。", "error");
      return;
    }
    setItems(data.documents);
    setLoaded(true);
    setUnavailable(false);
  }, [router]);

  const listFailed = useCallback(() => {
    setLoaded(false);
    setItems([]);
    toast("无法连接本地服务，请检查服务是否运行。", "error");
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
        toast(me.data.error?.message ?? "服务暂不可用，请检查配置。", "error");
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
            toast(me.data.error?.message ?? "服务暂不可用，请检查配置。", "error");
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

  useEffect(() => {
    if (deleting) dialog.current?.showModal();
    else dialog.current?.close();
  }, [deleting]);

  useEffect(() => {
    if (publishing) publishDialog.current?.showModal();
    else publishDialog.current?.close();
  }, [publishing]);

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
      if (!response.ok) { toast(data.error?.message ?? "切换身份失败。", "error"); return; }
      setPreview(null);
      await loadAll(scope);
    } catch {
      toast("切换身份失败，请重试。", "error");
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
      toast("已退出登录。", "success");
      router.replace("/login");
    }
  }

  function select(file: File | undefined) {
    if (!file || uploadLock.current) return;
    const invalid = validateFile(file);
    if (invalid) { toast(invalid, "error"); return; }
    if (unavailable || !loaded || !actor) {
      toast("请先登录且确保本地保存服务可用后再上传。", "error");
      return;
    }
    if (!actor.canUpload) {
      toast("暂未开通资料上传权限，请联系平台或部门管理员配置。", "error");
      return;
    }
    uploadLock.current = true;
    setUpload({ name: file.name, percent: 0 });
    const request = new XMLHttpRequest();
    xhr.current = request;
    request.open("POST", "/api/documents");
    request.setRequestHeader("Content-Type", "application/pdf");
    request.setRequestHeader("X-File-Name", encodeURIComponent(file.name.normalize("NFC")));
    request.timeout = 60000;
    request.upload.onprogress = (event) => {
      if (event.lengthComputable) setUpload({ name: file.name, percent: Math.round(event.loaded / event.total * 100) });
    };
    const finish = () => { uploadLock.current = false; setUpload(null); xhr.current = null; };
    request.onload = async () => {
      let data: ApiError & { duplicate?: boolean; duplicateCleanupPending?: boolean; document?: DocumentView };
      try { data = JSON.parse(request.responseText); } catch { finish(); toast("上传响应无效，请刷新列表确认结果。", "error"); return; }
      finish();
      if (request.status >= 200 && request.status < 300 && data.document) {
        await loadAll(scope);
        toast(uploadNotice(data), "success");
      } else {
        toast(data.error?.message ?? "上传未完成，请刷新列表确认后再试。", "error");
      }
    };
    request.onerror = () => { finish(); toast("连接中断，请刷新列表确认是否已保存。", "error"); };
    request.ontimeout = () => { finish(); toast("上传超时，请刷新列表确认是否已保存。", "error"); };
    request.onabort = () => { finish(); toast("上传已取消；若已发送完成，请刷新列表确认保存结果。", "info"); };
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
      if (!response.ok) { toast(data.error?.message ?? "删除未完成，请重试。", "error"); return; }
      setDeleting(null);
      await loadAll(scope);
      toast(data.cleanupPending ? "资料已停用，不可读取；文件清理待重试。" : "资料已删除。", "success");
    } catch {
      toast("连接中断，请刷新列表确认删除结果。", "error");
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
    setPublishExternal(Boolean(item.externalAllowed));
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
          externalAllowed: publishClass === "restricted" ? false : publishExternal,
        }),
      });
      const data = await response.json() as ApiError;
      if (!response.ok) { toast(data.error?.message ?? "发布未完成，请重试。", "error"); return; }
      setPublishing(null);
      await loadAll(scope);
      toast(`已发布给「${deptName(publishDept)}」，本部门同事只读可见，部门管理员可管理。`, "success");
    } catch {
      toast("连接中断，请刷新列表确认发布结果。", "error");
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
      if (!response.ok) { toast(data.error?.message ?? "撤权未完成，请重试。", "error"); return; }
      await loadAll(scope);
      toast(`已撤回「${item.filename}」的部门共享，其他成员即时不可见。`, "success");
    } catch {
      toast("连接中断，请刷新列表确认撤权结果。", "error");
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
      if (!response.ok) { toast(data.error?.message ?? "解析请求未完成，请重试。", "error"); return; }
      await loadAll(scope);
      toast("已提交解析，可在列表中查看进度。", "success");
    } catch {
      toast("连接中断，请刷新列表确认解析状态。", "error");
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
      if (!response.ok || !data.document) { toast(data.error?.message ?? "类型修正未完成，请重试。", "error"); return; }
      const updated = data.document;
      setItems((previous) => previous.map((entry) => entry.id === item.id ? { ...entry, documentType: updated.documentType } : entry));
      toast("资料类型已更新。", "success");
    } catch {
      toast("连接中断，请刷新列表确认类型是否已更新。", "error");
    } finally {
      setTypeBusyId(null);
    }
  }

  function openCitation(citation: Citation) {
    const item = items.find((entry) => entry.id === citation.documentId);
    if (!item) { toast("该资料来源已不在列表中，无法打开；请刷新后重试。", "error"); return; }
    setPreview({ document: item, page: citation.pageNumber });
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
    <button type="button" className={`th-sort${sortKey === column ? " is-active" : ""}`} onClick={() => toggleSort(column)}>
      {label}
      <span className="th-sort-mark" aria-hidden="true">{sortKey === column ? (sortDir === "asc" ? "▲" : "▼") : "↕"}</span>
    </button>
  );

  const mockSwitcher = actor && provider === "mock" && mockUsers.length ? (
    <select
      className="type-select"
      aria-label="快速切换测试账号"
      value={actor.externalUserId}
      disabled={checking}
      onChange={(event) => void quickSwitchMock(event.target.value)}
    >
      {mockUsers.filter((u) => u.status === "active").map((u) => (
        <option key={u.userKey} value={u.externalUserId}>
          切换：{u.displayName}（{deptName(u.primaryDepartmentId)}）
        </option>
      ))}
    </select>
  ) : null;

  return (
    <AppShell
      active="documents"
      breadcrumb="资料库"
      user={actor ? { name: actor.displayName, meta: userMeta } : null}
      showPermissions={canAccessPermissions}
      topbarExtra={mockSwitcher}
      onLogout={() => void logout()}
    >
      <main className="workspace document-workspace">
        <section className="document-intro" aria-labelledby="project-title">
          <div>
            <p className="eyebrow">KNOWLEDGE / 资料管理</p>
            <h1 id="project-title">资料库<span className="title-dot">.</span></h1>
            <p className="summary">从一份 PDF 开始，按部门权限安全整理、共享与问答。</p>
          </div>
          <div className="document-count"><strong>{count}</strong><span>可见资料</span></div>
        </section>

        <nav className="feature-steps" aria-label="功能流程">
          <span className="step"><span className="step-index">01</span>身份登录与上传</span>
          <span className="step"><span className="step-index">02</span>解析、预览与发布</span>
          <span className="step"><span className="step-index">03</span>受控提问与引用</span>
        </nav>

        {unavailable ? (
          <aside className="setup-note">
            <strong>本地保存尚未配置</strong>
            <p>请检查专用数据库和文件加密密钥配置，配置有效后才能保存资料。</p>
            <a href="#configuration">查看配置说明</a>
          </aside>
        ) : null}

        {!unavailable && authChecked && !actor ? (
          <aside className="setup-note">
            <strong>请先登录企业身份</strong>
            <p>
              {provider === "feishu"
                ? "请使用飞书账号登录后查看、上传或提问有权访问的资料。"
                : "当前处于隔离测试身份源，请前往登录页选择测试角色（平台管理员 / 部门管理员 / 员工）开始体验。"}
            </p>
            <Link href="/login">前往登录</Link>
          </aside>
        ) : null}

        {actor && !actor.canUpload ? (
          <aside className="setup-note">
            <strong>当前账号未开通资料上传权限</strong>
            <p>你仍可浏览、下载和提问已授权给你的部门资料；如需上传，请联系平台管理员或获授权的部门管理员开通。</p>
            {canAccessPermissions ? <Link href="/admin/permissions">前往权限配置</Link> : <Link href="/login">切换账号</Link>}
          </aside>
        ) : null}

        <p className="parse-guide">先把 PDF 传上来（默认私有），手动触发解析后即可提问，也可显式发布给本部门共享。</p>

        <section className={`upload-zone${dragging ? " dragging" : ""}${actor && !actor.canUpload ? " disabled-zone" : ""}`}
          aria-labelledby="upload-title"
          onDragOver={(event) => { event.preventDefault(); if (!uploadDisabled) setDragging(true); }}
          onDragLeave={() => setDragging(false)}
          onDrop={(event) => {
            event.preventDefault(); setDragging(false);
            if (event.dataTransfer.files.length > 1) { toast("请一次上传一份 PDF。", "error"); return; }
            select(event.dataTransfer.files[0]);
          }}>
          <div className="upload-symbol" aria-hidden="true"><UploadIcon width={22} height={22} /></div>
          <div className="upload-copy">
            <h2 id="upload-title">上传 PDF</h2>
            <p>{actor && !actor.canUpload ? "暂未开通上传权限，仅已配置人员可上传资料" : "拖拽文件到这里，或从电脑中选择"}</p>
            <span>仅支持 PDF · 单个文件不超过 100 MB · 上传默认私有，发布后才对部门共享</span>
          </div>
          <input ref={input} id="pdf-input" className="file-input" type="file" accept=".pdf,application/pdf"
            aria-label="选择 PDF 文件" disabled={uploadDisabled}
            onChange={(event) => { select(event.target.files?.[0]); event.target.value = ""; }} />
          <button className="btn btn--primary" disabled={uploadDisabled} onClick={() => input.current?.click()}>
            选择文件 <span aria-hidden="true">↗</span>
          </button>
        </section>

        {upload ? (
          <div className="upload-progress" role="status">
            <span>{upload.name} · {upload.percent === 100 ? "正在保存，请稍候" : `上传中 ${upload.percent}%`}</span>
            <progress max={100} value={upload.percent} aria-label="上传进度" />
            <button onClick={() => xhr.current?.abort()}>取消上传</button>
          </div>
        ) : null}

        <section className="document-list" aria-labelledby="list-title">
          <div className="list-heading">
            <div className="scope-heading">
              <h2 id="list-title">资料列表 <span>{loaded ? items.length : "--"}</span></h2>
              <div className="scope-tabs" role="tablist" aria-label="资料归属筛选">
                {([["all", "全部可见"], ["mine", "我的资料"], ["department", "部门资料"]] as const).map(([key, label]) => (
                  <button
                    key={key}
                    type="button"
                    role="tab"
                    aria-selected={scope === key}
                    className={`scope-tab${scope === key ? " active" : ""}`}
                    onClick={() => { setScope(key); setPageIndex(1); }}
                  >
                    {label}
                  </button>
                ))}
              </div>
            </div>
            <div className="list-controls">
              <input type="search" aria-label="搜索文件名" placeholder="搜索文件名" value={search} onChange={(event) => { setSearch(event.target.value); setPageIndex(1); }} />
              <button className="text-button" onClick={() => void loadAll(scope)} disabled={checking || Boolean(upload)}>
                {checking ? "检查中…" : "重新检查"}
              </button>
            </div>
          </div>

          {loaded && shown.length ? (
            <>
              <div className="table-toolbar">
                <span className="meta">共 <strong>{sorted.length}</strong> 份{search ? ` · 已筛选` : ""}，当前显示第 <strong>{rangeStart}–{rangeEnd}</strong> 条</span>
                <span>按表头排序</span>
              </div>
              <div className="table-wrap">
                <table>
                  <thead>
                    <tr>
                      <th aria-sort={sortKey === "filename" ? (sortDir === "asc" ? "ascending" : "descending") : "none"}>{sortButton("filename", "文件名")}</th>
                      <th>共享范围</th>
                      <th>类型</th>
                      <th aria-sort={sortKey === "size" ? (sortDir === "asc" ? "ascending" : "descending") : "none"}>{sortButton("size", "大小")}</th>
                      <th aria-sort={sortKey === "createdAt" ? (sortDir === "asc" ? "ascending" : "descending") : "none"}>{sortButton("createdAt", "上传时间")}</th>
                      <th aria-sort={sortKey === "status" ? (sortDir === "asc" ? "ascending" : "descending") : "none"}>{sortButton("status", "资料状态")}</th>
                      <th>解析</th>
                      <th>操作</th>
                    </tr>
                  </thead>
                  <tbody>
                    {shown.map((item) => {
                      const manageable = Boolean(item.canManage);
                      return (
                        <tr key={item.id}>
                          <td><span className="pdf-label">PDF</span><span className="filename">{item.filename}</span></td>
                          <td>
                            <span className={`status-badge ${item.shareScope === "department" ? "parse-active" : "parse-idle"}`}>
                              {item.shareScope === "department" ? `部门 · ${deptName(item.departmentId)}` : "私有"}
                            </span>
                            {item.externalAllowed && item.classification !== "restricted"
                              ? <span className="parse-hint">已批准外发</span>
                              : <span className="parse-hint">仅本地处理</span>}
                          </td>
                          <td>
                            {item.status !== "deleted" && manageable ? (
                              <select className="type-select" value={item.documentType ?? ""} disabled={typeBusyId !== null || Boolean(upload)}
                                aria-label={`设置「${item.filename}」的资料类型`} onChange={(event) => void changeType(item, event.target.value)}>
                                <option value="" disabled>未分类</option>
                                {DOCUMENT_TYPES.map((type) => <option key={type} value={type}>{type}</option>)}
                              </select>
                            ) : <span className="status-badge parse-idle">{item.documentType ?? "未分类"}</span>}
                          </td>
                          <td>{formatSize(item.sizeBytes)}</td>
                          <td>{new Date(item.createdAt).toLocaleString("zh-CN", { hour12: false })}</td>
                          <td><span className={`status-badge status-${item.status}`}>{statusLabel(item.status, item.cleanupPending)}</span></td>
                          <td>
                            {item.parseStatus === "running" || item.parseStatus === "queued" ? (
                              <div className="parse-progress-cell">
                                <span className={`status-badge ${parseTone(item.parseStatus)}`}>
                                  {item.parseTotal > 0 ? `${parseLabel(item.parseStatus)} · ${item.parseProgress}/${item.parseTotal} 页` : parseLabel(item.parseStatus)}
                                </span>
                                {item.parseTotal > 0 ? (
                                  <span className="parse-bar" aria-hidden="true">
                                    <span style={{ width: `${Math.round(item.parseProgress / item.parseTotal * 100)}%` }} />
                                  </span>
                                ) : null}
                              </div>
                            ) : (
                              <>
                                <span className={`status-badge ${parseTone(item.parseStatus)}`}>{parseLabel(item.parseStatus)}</span>
                                {parseHint(item.parseStatus, item.parseError, item.parseTotal)
                                  ? <p className="parse-hint">{parseHint(item.parseStatus, item.parseError, item.parseTotal)}</p> : null}
                              </>
                            )}
                          </td>
                          <td className="row-actions">
                            {item.status !== "deleted" ? <a href={`/api/documents/${item.id}/file`}>下载</a> : null}
                            {item.status !== "deleted" ? (
                              <button className="preview-entry" onClick={() => setPreview({ document: item, page: 1 })}>解析与预览</button>
                            ) : null}
                            {item.status !== "deleted" && manageable ? (
                              <details className="more-menu">
                                <summary aria-label={`更多操作：${item.filename}`}>更多 <MoreIcon width={14} height={14} /></summary>
                                <div className="more-menu-panel">
                                  {canStartParse(item.parseStatus) ? (
                                    <button disabled={parseBusyId !== null || Boolean(upload)}
                                      onClick={(event) => { closeRowMenu(event.currentTarget); void startParse(item); }}>
                                      {parseBusyId === item.id ? "提交中…" : "开始解析"}
                                    </button>
                                  ) : null}
                                  {item.shareScope !== "department" ? (
                                    <button disabled={busyShare || Boolean(upload)}
                                      onClick={(event) => { closeRowMenu(event.currentTarget); openPublishDialog(item); }}>发布给部门</button>
                                  ) : (
                                    <button disabled={busyShare || Boolean(upload)}
                                      onClick={(event) => { closeRowMenu(event.currentTarget); void revokeShare(item); }}>撤回共享</button>
                                  )}
                                  <button className="is-danger" disabled={Boolean(upload) || busyDelete}
                                    onClick={(event) => { closeRowMenu(event.currentTarget); setDeleting(item); }}>
                                    {item.cleanupPending ? "重试清理" : "删除"}
                                  </button>
                                </div>
                              </details>
                            ) : null}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
              {totalPages > 1 ? (
                <div className="pagination">
                  <span>第 <strong>{safePage}</strong> / {totalPages} 页 · 每页 {PAGE_SIZE} 条</span>
                  <div className="pagination-pages">
                    <button className="btn btn--secondary btn--sm" disabled={safePage <= 1} onClick={() => setPageIndex(safePage - 1)}>上一页</button>
                    <button className="btn btn--secondary btn--sm" disabled={safePage >= totalPages} onClick={() => setPageIndex(safePage + 1)}>下一页</button>
                  </div>
                </div>
              ) : null}
            </>
          ) : !loaded && checking ? (
            <div className="skeleton-list" aria-hidden="true">
              <div className="skeleton w-40" />
              <div className="skeleton w-80" />
              <div className="skeleton w-60" />
              <div className="skeleton w-80" />
            </div>
          ) : (
            <div className="empty-state">
              <span className="empty-mark" aria-hidden="true"><InboxIcon /></span>
              <h3>{!loaded ? "资料尚未加载" : search ? "没有匹配的资料" : "还没有资料"}</h3>
              <p>
                {!loaded
                  ? (actor ? "连接本地保存服务后，你的资料会显示在这里。" : "请先登录企业身份，再查看你有权访问的资料。")
                  : search
                    ? "换个文件名试试。"
                    : actor?.isPlatformAdmin && !actor.canUpload
                      ? "平台管理员默认不查看部门业务正文，可前往「权限配置」分配上传权与部门管理员。"
                      : "上传第一份 PDF，或等待部门管理员发布部门资料。"}
              </p>
            </div>
          )}
          <p className="list-caption">按表头可排序，分页展示；上传成功仅代表已保存；解析需手动触发，解析完成后即可提问。</p>
        </section>

        <section className="cross-qa" aria-labelledby="cross-qa-title">
          <h2 id="cross-qa-title">跨资料库提问 <span>仅在当前身份有权查看且已解析的资料内取证</span></h2>
          <QuestionPanel question={crossQuestion} onQuestionChange={setCrossQuestion} onJump={openCitation} />
        </section>

        <details className="configuration" id="configuration">
          <summary>本地保存需要哪些配置？</summary>
          <p>需要专用 PostgreSQL 数据库、获准安装的 pg 驱动、仓库外文件目录，以及服务端文件加密密钥。详细步骤见项目 README。</p>
          <p>服务不会自动建库或执行迁移。配置缺失时不保存文件，不调用外部 AI，也不会用示例资料代替真实结果。</p>
        </details>

        {preview ? (
          <DocumentPreview
            key={`${preview.document.id}-${preview.page}`}
            document={preview.document}
            initialPage={preview.page}
            onClose={() => setPreview(null)}
          />
        ) : null}

        <dialog ref={publishDialog} className="delete-dialog"
          onCancel={(event) => { if (busyShare) event.preventDefault(); else setPublishing(null); }}
          aria-labelledby="publish-title">
          <p className="eyebrow">部门资料共享</p>
          <h2 id="publish-title">发布给部门</h2>
          <p className="delete-filename">{publishing?.filename}</p>
          <div className="publish-fields">
            <label>
              目标部门
              <select className="type-select" value={publishDept} onChange={(event) => setPublishDept(event.target.value)}>
                {publishableDeptIds.map((deptId) => (
                  <option key={deptId} value={deptId}>{deptName(deptId)}</option>
                ))}
              </select>
            </label>
            <label>
              密级分类
              <select className="type-select" value={publishClass}
                onChange={(event) => {
                  const next = event.target.value as DocumentClassification;
                  setPublishClass(next);
                  if (next === "restricted") setPublishExternal(false);
                }}>
                <option value="internal">内部（internal）</option>
                <option value="confidential">保密（confidential）</option>
                <option value="restricted">严格受限（restricted · 禁止外发）</option>
              </select>
            </label>
            <label className="checkbox-row">
              <input type="checkbox" checked={publishClass === "restricted" ? false : publishExternal}
                disabled={publishClass === "restricted"}
                onChange={(event) => setPublishExternal(event.target.checked)} />
              允许发送到外部大模型（默认关闭，未批准时仅走本地回答）
            </label>
          </div>
          <div className="dialog-actions">
            <button disabled={busyShare} onClick={() => setPublishing(null)}>取消</button>
            <button className="btn btn--primary" disabled={busyShare || !publishDept} onClick={() => void submitPublish()}>
              {busyShare ? "发布中…" : "确认发布"}
            </button>
          </div>
        </dialog>

        <dialog ref={dialog} className="delete-dialog"
          onCancel={(event) => { if (busyDelete) event.preventDefault(); else setDeleting(null); }}
          aria-labelledby="delete-title">
          <p className="eyebrow">资料管理</p>
          <h2 id="delete-title">{deleting?.cleanupPending ? "重试文件清理？" : "删除这份资料？"}</h2>
          <p className="delete-filename">{deleting?.filename}</p>
          <p>删除后资料立即不可访问。文件清理失败时可以重试。</p>
          <div className="dialog-actions">
            <button disabled={busyDelete} onClick={() => setDeleting(null)}>取消</button>
            <button className="btn btn--danger" disabled={busyDelete} onClick={() => void remove()}>
              {busyDelete ? "处理中…" : "确认删除"}
            </button>
          </div>
        </dialog>
      </main>
    </AppShell>
  );
}
