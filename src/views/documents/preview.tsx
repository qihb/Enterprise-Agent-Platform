"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import dynamic from "next/dynamic";
import { completed, type PageView, type ParseJob } from "../../modules/parsing/types";
import { parseLabel } from "../../modules/parsing/labels";
import type { DocumentView } from "../../modules/documents/types";
import { QuestionPanel, type Citation } from "./qa-panel";

const PdfCanvas = dynamic(() => import("./pdf-canvas").then((module) => module.PdfCanvas), {
  ssr: false, loading: () => <p>正在加载 PDF 阅读组件…</p>,
});
const errorMessages = {
  invalid_pdf: "PDF 损坏或无法读取，请核对原文件。",
  password_required: "PDF 需要密码，本轮不支持密码输入。",
  limit_exceeded: "超过解析限额：最多 200 页、正文总量 5 MiB。",
  timeout: "解析超过 60 秒，可核对文件后重试。",
  worker_failed: "解析进程未完成，可重试。",
  storage_failed: "原文件读取失败，请检查本地存储。",
};
export function PageText({ page, loading }: { page: PageView | null; loading: boolean }) {
  return <div className="page-text">
    {loading ? <p className="preview-placeholder">正在读取正文…</p>
      : page ? <><div className="page-text-meta">第 {page.pageNumber} 页 <span>{page.textLength} 字符 · 已解密</span></div>
        {page.extractionStatus === "no_text"
          ? <p className="preview-placeholder">本页未提取到文本。可能为空白页或图片文字，请对照原 PDF；本轮不含 OCR。</p>
          : <pre>{page.text}</pre>}</>
        : <p className="preview-placeholder">解析完成后，逐页正文将在这里显示。</p>}
  </div>;
}

export function DocumentPreview({ document, onClose, initialPage = 1 }: { document: DocumentView; onClose: () => void; initialPage?: number }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const action = useRef<AbortController | null>(null);
  const [job, setJob] = useState<ParseJob | null>(null);
  const [known, setKnown] = useState(false);
  const [unavailable, setUnavailable] = useState(false);
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  const [pageNumber, setPageNumber] = useState(initialPage);
  const [pageCount, setPageCount] = useState(0);
  const [page, setPage] = useState<PageView | null>(null);
  const [loading, setLoading] = useState(false);
  const [pdfError, setPdfError] = useState("");
  const [tab, setTab] = useState<"pdf" | "text">("pdf");
  const [revision, setRevision] = useState(0);
  const onPdfCount = useCallback((count: number) => setPageCount(count), []);
  const onPdfFailure = useCallback((error: string) => setPdfError(error), []);

  useEffect(() => {
    dialog.current?.showModal();
    return () => action.current?.abort();
  }, []);
  useEffect(() => {
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    const poll = async () => {
      try {
        const response = await fetch(`/api/documents/${document.id}/parse`, {
          cache: "no-store", signal: AbortSignal.any([controller.signal, AbortSignal.timeout(10000)]),
        });
        const data = await response.json();
        if (controller.signal.aborted) return;
        if (!response.ok) throw new Error(data.error?.message ?? "解析状态读取失败。");
        setJob((old) => old?.updatedAt === data.job?.updatedAt && old?.status === data.job?.status ? old : data.job);
        setKnown(true); setUnavailable(false); setMessage("");
      } catch (error) {
        if (controller.signal.aborted) return;
        setUnavailable(true); setPage(null); setKnown(false); setJob(null);
        setMessage(error instanceof Error ? error.message : "无法连接本地服务。");
      } finally {
        if (!controller.signal.aborted) timer = setTimeout(() => void poll(), 2000);
      }
    };
    void poll();
    return () => { controller.abort(); clearTimeout(timer); };
  }, [document.id, revision]);

  const canRead = Boolean(job && completed(job.status) && !unavailable);
  const jobId = job?.id;
  useEffect(() => {
    if (!canRead || !jobId) return;
    const controller = new AbortController();
    void fetch(`/api/documents/${document.id}/pages/${pageNumber}`, {
      cache: "no-store", signal: AbortSignal.any([controller.signal, AbortSignal.timeout(10000)]),
    }).then(async (response) => {
      const data = await response.json();
      if (controller.signal.aborted) return;
      if (!response.ok) throw new Error(data.error?.message ?? "正文读取失败。");
      if (data.page?.jobId !== jobId || data.page?.pageNumber !== pageNumber) throw new Error("正文版本不匹配，请重新检查。");
      setPage(data.page); setLoading(false);
    }).catch((error) => {
      if (!controller.signal.aborted) { setPage(null); setLoading(false); setMessage(error instanceof Error ? error.message : "正文读取失败。"); }
    });
    return () => controller.abort();
  }, [document.id, pageNumber, jobId, canRead, revision]);

  async function start() {
    if (busy) return;
    const controller = new AbortController();
    action.current = controller;
    setBusy(true); setMessage("");
    try {
      const response = await fetch(`/api/documents/${document.id}/parse`, {
        method: "POST", signal: AbortSignal.any([controller.signal, AbortSignal.timeout(10000)]),
      });
      const data = await response.json();
      if (controller.signal.aborted) return;
      if (!response.ok) throw new Error(data.error?.message ?? "解析请求未完成。");
      setJob(data.job); setPage(null); setRevision((r) => r + 1);
    } catch (error) {
      if (!controller.signal.aborted) setMessage(error instanceof Error ? error.message : "请求中断，请重新检查状态。");
    } finally { if (!controller.signal.aborted) setBusy(false); }
  }
  function turn(next: number) {
    setPage(null); setLoading(canRead); setMessage(""); setPageNumber(next);
  }
  // 点问答出处跳页：限当前这份资料的引用；有权读取时同步加载目标页正文。
  function goto(citation: Citation) {
    if (citation.documentId !== document.id) return;
    setPage(null); setLoading(canRead); setMessage(""); setPageNumber(citation.pageNumber);
  }
  const total = job?.pageCount || pageCount;
  const shownPage = canRead && page?.pageNumber === pageNumber && page.jobId === jobId ? page : null;
  const working = job?.status === "queued" || job?.status === "running";
  return <dialog className="preview-dialog" ref={dialog} onCancel={onClose} aria-labelledby="preview-title">
    <header className="preview-header"><div><p className="eyebrow">DOCUMENT / READ</p>
      <h2 id="preview-title">{document.filename}</h2></div>
      <button className="preview-close" onClick={onClose} aria-label="关闭预览">关闭 ×</button></header>
    <div className="preview-toolbar">
      <span className={`parse-status${job?.status === "failed" ? " parse-error" : ""}`}>{known
        ? working && job && job.totalPages > 0 ? `${parseLabel(job.status)} · ${job.progressPages}/${job.totalPages} 页` : parseLabel(job?.status ?? null)
        : "检查解析状态…"}</span>
      <div className="preview-actions">
        {known && !job || job?.status === "failed" ? <button className="primary-button" disabled={busy || unavailable} onClick={() => void start()}>{busy ? "提交中…" : job ? "重试解析" : "开始解析"}</button> : null}
        <button className="text-button" onClick={() => { setPage(null); setLoading(canRead); setRevision((r) => r + 1); }}>重新检查</button>
        <a href={`/api/documents/${document.id}/file`}>下载原 PDF</a>
      </div>
    </div>
    {working ? <>
      <p className="preview-note" role="status">后台处理中，可关闭预览稍后查看。若一直等待，请运行 <code>corepack pnpm parse:worker</code>。</p>
      {job && job.totalPages > 0 ? <div className="preview-progress">
        <progress max={job.totalPages} value={job.progressPages} aria-label="解析进度" />
        <span>{job.progressPages}/{job.totalPages} 页</span></div> : null}
    </> : null}
    {job?.errorCode ? <p className="preview-note warning">{errorMessages[job.errorCode]}</p> : null}
    {job?.status === "partial" ? <p className="preview-note warning">部分页面没有可提取文字，请逐页核对；不代表其他页面的提取质量已验收。</p> : null}
    {message ? <p className="preview-note warning" role="alert">{message}</p> : null}
    <div className="preview-pagination"><span>PDF 页序号，不一定对应印刷页码</span><div>
      <button disabled={pageNumber <= 1} onClick={() => turn(pageNumber - 1)}>上一页</button>
      <strong>{pageNumber} / {total || "--"}</strong>
      <button disabled={!total || pageNumber >= total} onClick={() => turn(pageNumber + 1)}>下一页</button></div></div>
    <div className="preview-tabs" role="group" aria-label="预览内容">
      <button aria-pressed={tab === "pdf"} onClick={() => setTab("pdf")}>原 PDF</button>
      <button aria-pressed={tab === "text"} onClick={() => setTab("text")}>解析正文</button>
    </div>
    <div className={`preview-columns show-${tab}`}>
      <section className="preview-original"><h3>原 PDF <span>保留原始版式</span></h3>
        {unavailable ? <p className="preview-placeholder">资料暂不可访问，原 PDF 已隐藏。</p>
          : pdfError ? <p className="preview-placeholder">{pdfError}</p>
            : <PdfCanvas documentId={document.id} pageNumber={pageNumber} onPageCount={onPdfCount} onFailure={onPdfFailure} />}</section>
      <section className="preview-extracted"><h3>解析正文 <span>数据库读取 · 纯文本</span></h3>
        <PageText page={shownPage} loading={canRead && (loading || !shownPage) && !message} /></section>
    </div>
    {unavailable ? null : <QuestionPanel documentId={document.id} documentName={document.filename} onJump={goto} />}
    <footer className="preview-footer">本地解析，不外发文件。正文保留基础换行，不保证复杂表格与阅读顺序还原；扫描件需另行 OCR。</footer>
  </dialog>;
}
