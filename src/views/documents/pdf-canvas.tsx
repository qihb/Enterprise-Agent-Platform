"use client";

import { useEffect, useRef, useState } from "react";
import type { PDFDocumentProxy, PDFDocumentLoadingTask, RenderTask } from "pdfjs-dist";

export function PdfCanvas({ documentId, pageNumber, onPageCount, onFailure }: {
  documentId: string; pageNumber: number; onPageCount: (count: number) => void; onFailure: (message: string) => void;
}) {
  const host = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const [pdf, setPdf] = useState<PDFDocumentProxy | null>(null);
  const [width, setWidth] = useState(480);
  const [readyPage, setReadyPage] = useState(0);

  useEffect(() => {
    const observer = new ResizeObserver((entries) => setWidth(Math.max(100, entries[0].contentRect.width)));
    if (host.current) observer.observe(host.current);
    return () => observer.disconnect();
  }, []);
  useEffect(() => {
    const controller = new AbortController();
    let loading: PDFDocumentLoadingTask | undefined;
    void (async () => {
      const [engine, response] = await Promise.all([
        import("pdfjs-dist"),
        fetch(`/api/documents/${documentId}/file`, { cache: "no-store",
          signal: AbortSignal.any([controller.signal, AbortSignal.timeout(15000)]) }),
      ]);
      if (!response.ok) throw new Error("原文件不存在或已不可访问。");
      const data = new Uint8Array(await response.arrayBuffer());
      if (controller.signal.aborted) return;
      engine.GlobalWorkerOptions.workerSrc = "/api/pdf-assets/worker";
      loading = engine.getDocument({ data,
        cMapUrl: "/api/pdf-assets/cmaps/", cMapPacked: true,
        standardFontDataUrl: "/api/pdf-assets/standard_fonts/", wasmUrl: "/api/pdf-assets/wasm/" });
      const document = await loading.promise;
      if (!controller.signal.aborted) { setPdf(document); onPageCount(Math.min(document.numPages, 200)); }
    })().catch((error: Error) => {
      if (!controller.signal.aborted) onFailure(error.name === "PasswordException"
        ? "原 PDF 需要密码，本轮不支持密码输入。" : error.message === "原文件不存在或已不可访问。"
          ? error.message : "原 PDF 暂时无法预览，可下载后核对。");
    });
    return () => { controller.abort(); void loading?.destroy().catch(() => {}); };
  }, [documentId, onPageCount, onFailure]);
  useEffect(() => {
    if (!pdf) return;
    let cancelled = false;
    let task: RenderTask | undefined;
    void (async () => {
      const page = await pdf.getPage(pageNumber);
      if (cancelled || !canvas.current) return;
      const base = page.getViewport({ scale: 1 });
      const scale = Math.min(width / base.width, 1.5, Math.sqrt(4000000 / (base.width * base.height)));
      const viewport = page.getViewport({ scale });
      const element = canvas.current;
      const context = element.getContext("2d");
      if (!context) throw new Error();
      element.width = Math.ceil(viewport.width);
      element.height = Math.ceil(viewport.height);
      task = page.render({ canvasContext: context, canvas: element, viewport });
      await task.promise;
      if (!cancelled) setReadyPage(pageNumber);
      page.cleanup();
    })().catch(() => { if (!cancelled) onFailure("本页 PDF 渲染失败，请下载原文件核对。"); });
    return () => { cancelled = true; task?.cancel(); };
  }, [pdf, pageNumber, width, onFailure]);
  return <div className="relative flex max-h-[70vh] w-full justify-center overflow-auto rounded-lg bg-surface-sunken" ref={host}>
    <p className="absolute p-6 text-sm text-ink-muted" hidden={readyPage === pageNumber}>正在读取原 PDF…</p>
    <canvas ref={canvas} aria-label={`原 PDF 第 ${pageNumber} 页`}
      className="max-w-full"
      style={{ visibility: readyPage === pageNumber ? "visible" : "hidden" }} />
  </div>;
}
