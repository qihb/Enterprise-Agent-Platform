"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import dynamic from "next/dynamic";
import { Download, RefreshCw } from "lucide-react";
import { completed, type BlockView, type ParseJob } from "../../modules/parsing/types";
import { parseLabel, parseErrorReason, locatorText, unitLabel } from "../../modules/parsing/labels";
import type { DocumentView } from "../../modules/documents/types";
import { QuestionPanel, type Citation } from "./qa-panel";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Progress } from "@/components/ui/progress";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { cn } from "@/lib/utils";

const PdfCanvas = dynamic(() => import("./pdf-canvas").then((module) => module.PdfCanvas), {
  ssr: false, loading: () => <p className="text-sm text-ink-muted">正在加载 PDF 阅读组件…</p>,
});
export function PageText({ page, loading, sourceType }: { page: BlockView | null; loading: boolean; sourceType: "pdf" | "docx" }) {
  return <div className="flex flex-col gap-2">
    {loading ? <p className="text-sm text-ink-muted">正在读取正文…</p>
      : page ? <><div className="text-xs text-ink-muted">{locatorText(page)} <span>{page.textLength} 字符 · 已解密</span></div>
        {page.extractionStatus === "no_text"
          ? <p className="text-sm text-ink-muted">{sourceType === "docx"
            ? "本段未提取到文本，可能为图片或空白内容；本轮不含 OCR。"
            : "本页未提取到文本。可能为空白页或图片文字，请对照原 PDF；本轮不含 OCR。"}</p>
          : <pre className="rounded-lg border border-border bg-surface-muted p-3 text-sm whitespace-pre-wrap text-ink">{page.text}</pre>}</>
        : <p className="text-sm text-ink-muted">{sourceType === "docx" ? "解析完成后，逐块正文将在这里显示。" : "解析完成后，逐页正文将在这里显示。"}</p>}
  </div>;
}

export function DocumentPreview({ document, onClose, initialPage = 1 }: { document: DocumentView; onClose: () => void; initialPage?: number }) {
  const action = useRef<AbortController | null>(null);
  const [job, setJob] = useState<ParseJob | null>(null);
  const [known, setKnown] = useState(false);
  const [unavailable, setUnavailable] = useState(false);
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  const [pageNumber, setPageNumber] = useState(initialPage);
  const [pageCount, setPageCount] = useState(0);
  const [page, setPage] = useState<BlockView | null>(null);
  const [loading, setLoading] = useState(false);
  const [pdfError, setPdfError] = useState("");
  // DOCX 无原始版式可画，默认停在「解析正文」；PDF 仍先看原 PDF。
  const [tab, setTab] = useState<"pdf" | "text">(document.sourceType === "docx" ? "text" : "pdf");
  const [revision, setRevision] = useState(0);
  const isDocx = document.sourceType === "docx";
  const unit = unitLabel(document.sourceType);
  const onPdfCount = useCallback((count: number) => setPageCount(count), []);
  const onPdfFailure = useCallback((error: string) => setPdfError(error), []);

  useEffect(() => {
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
      if (data.page?.jobId !== jobId || data.page?.blockIndex !== pageNumber) throw new Error("正文版本不匹配，请重新检查。");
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
  // 点问答出处跳块：限当前这份资料的引用；有权读取时同步加载目标块正文。
  function goto(citation: Citation) {
    if (citation.documentId !== document.id) return;
    setPage(null); setLoading(canRead); setMessage(""); setPageNumber(citation.blockIndex);
  }
  const total = job?.pageCount || pageCount;
  const shownPage = canRead && page?.blockIndex === pageNumber && page.jobId === jobId ? page : null;
  const working = job?.status === "queued" || job?.status === "running";
  const parseError = parseErrorReason(job?.errorCode ?? null, job?.totalPages ?? 0);
  return <Dialog open onOpenChange={(open) => { if (!open) onClose(); }}>
    <DialogContent showCloseButton={false}
      className="flex max-h-[90vh] w-[min(1100px,calc(100vw-2rem))] max-w-none flex-col gap-4 overflow-y-auto p-6 sm:max-w-none">
      <DialogHeader className="flex-row items-start justify-between gap-4">
        <div>
          <p className="font-mono text-[11px] font-semibold tracking-[0.16em] text-primary uppercase">Document / Read</p>
          <DialogTitle className="mt-1 text-lg">{document.filename}</DialogTitle>
        </div>
        <Button variant="outline" size="sm" onClick={onClose} aria-label="关闭预览">关闭 ×</Button>
      </DialogHeader>

      <div className="flex flex-wrap items-center justify-between gap-3">
        <Badge variant={job?.status === "failed" ? "destructive" : "secondary"}>
          {known
            ? working && job && job.totalPages > 0 ? `${parseLabel(job.status)} · ${job.progressPages}/${job.totalPages} ${unit.count}` : parseLabel(job?.status ?? null)
            : "检查解析状态…"}
        </Badge>
        <div className="flex items-center gap-2">
          {known && !job || job?.status === "failed" ? <Button size="sm" disabled={busy || unavailable} onClick={() => void start()}>{busy ? "提交中…" : job ? "重试解析" : "开始解析"}</Button> : null}
          <Button variant="outline" size="sm" onClick={() => { setPage(null); setLoading(canRead); setRevision((r) => r + 1); }}>
            <RefreshCw />重新检查
          </Button>
          <Button variant="outline" size="sm" nativeButton={false} render={<a href={`/api/documents/${document.id}/file`} />}>
            <Download />{isDocx ? "下载原文件" : "下载原 PDF"}
          </Button>
        </div>
      </div>

      {working ? <>
        <p className="text-sm text-ink-muted" role="status">后台处理中，可关闭预览稍后查看。若一直等待，请运行 <code className="rounded bg-surface-sunken px-1">corepack pnpm parse:worker</code>。</p>
        {job && job.totalPages > 0 ? <div className="flex items-center gap-3">
          <Progress value={job.progressPages} max={job.totalPages} className="flex-1" />
          <span className="text-xs text-ink-muted">{job.progressPages}/{job.totalPages} {unit.count}</span></div> : null}
      </> : null}
      {parseError ? <Alert variant="destructive"><AlertDescription>{parseError}</AlertDescription></Alert> : null}
      {job?.status === "partial" ? <Alert><AlertDescription>{isDocx ? "部分内容没有可提取文字，请逐块核对；不代表其他内容的提取质量已验收。" : "部分页面没有可提取文字，请逐页核对；不代表其他页面的提取质量已验收。"}</AlertDescription></Alert> : null}
      {job?.status === "no_text" ? <Alert><AlertDescription>{isDocx ? "整份资料未提取到文字，可能是图片或特殊内容；本轮不含 OCR，暂无法用于提问。" : "整份资料未提取到文字，可能是扫描件（图片型 PDF）；本轮不含 OCR，暂无法用于提问。"}</AlertDescription></Alert> : null}
      {message ? <Alert variant="destructive"><AlertDescription>{message}</AlertDescription></Alert> : null}

      <div className="flex items-center justify-between gap-3">
        <span className="text-xs text-ink-muted">{isDocx ? "按标题分节，序号为块顺序" : "PDF 页序号，不一定对应印刷页码"}</span>
        <div className="flex items-center gap-2">
          <Button variant="outline" size="sm" disabled={pageNumber <= 1} onClick={() => turn(pageNumber - 1)}>上一{unit.one}</Button>
          <strong className="min-w-[70px] text-center text-[13px]">{pageNumber} / {total || "--"}</strong>
          <Button variant="outline" size="sm" disabled={!total || pageNumber >= total} onClick={() => turn(pageNumber + 1)}>下一{unit.one}</Button>
        </div>
      </div>

      {isDocx ? (
        <section className="flex flex-col gap-2 rounded-xl border border-border p-4">
          <h3 className="flex items-baseline gap-2 text-[13px] font-semibold">解析正文 <span className="text-xs font-normal text-ink-muted">数据库读取 · 纯文本</span></h3>
          <PageText page={shownPage} loading={canRead && (loading || !shownPage) && !message} sourceType={document.sourceType} />
        </section>
      ) : (
        <Tabs value={tab} onValueChange={(value) => setTab(value as "pdf" | "text")}>
          <TabsList>
            <TabsTrigger value="pdf">原 PDF</TabsTrigger>
            <TabsTrigger value="text">解析正文</TabsTrigger>
          </TabsList>
          <TabsContent value="pdf" keepMounted>
            <section className="flex flex-col gap-2 rounded-xl border border-border p-4">
              <h3 className="flex items-baseline gap-2 text-[13px] font-semibold">原 PDF <span className="text-xs font-normal text-ink-muted">保留原始版式</span></h3>
              {unavailable ? <p className="text-sm text-ink-muted">资料暂不可访问，原 PDF 已隐藏。</p>
                : pdfError ? <p className="text-sm text-ink-muted">{pdfError}</p>
                  : <PdfCanvas documentId={document.id} pageNumber={pageNumber} onPageCount={onPdfCount} onFailure={onPdfFailure} />}
            </section>
          </TabsContent>
          <TabsContent value="text">
            <section className="flex flex-col gap-2 rounded-xl border border-border p-4">
              <h3 className="flex items-baseline gap-2 text-[13px] font-semibold">解析正文 <span className="text-xs font-normal text-ink-muted">数据库读取 · 纯文本</span></h3>
              <PageText page={shownPage} loading={canRead && (loading || !shownPage) && !message} sourceType={document.sourceType} />
            </section>
          </TabsContent>
        </Tabs>
      )}

      {unavailable ? null : <QuestionPanel documentId={document.id} documentName={document.filename} onJump={goto} />}
      <p className={cn("text-xs text-subtle")}>本地解析，不外发文件。正文保留基础换行，不保证复杂表格与阅读顺序还原；扫描件需另行 OCR。</p>
    </DialogContent>
  </Dialog>;
}
