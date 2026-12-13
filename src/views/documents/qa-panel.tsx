"use client";

import { useRef, useState } from "react";

// 与服务层 QUESTION_MAX_CHARS 保持一致，避免提交无效问题。
export const MAX_QUESTION_CHARS = 200;

export type Citation = {
  documentId: string;
  filename: string;
  pageNumber: number;
  chunkIndex: number;
  snippet: string;
};

export type Answer = {
  level: "l0" | "l1";
  found: boolean;
  answer: string | null;
  citations: Citation[];
};

export function canAsk(question: string) {
  const trimmed = question.trim();
  return trimmed.length > 0 && [...trimmed].length <= MAX_QUESTION_CHARS;
}

// 同一份资料内引用时，回答正文已带「文件名 + 页码」，无需重复展示。
// 只有跨资料库、来源不一致时才在下方列出可点击出处。
export function showsReferencedFiles(citations: Citation[]) {
  return citations.length > 1 && new Set(citations.map((item) => item.documentId)).size > 1;
}

export async function askQuestion(options: { question: string; documentId?: string; signal?: AbortSignal }) {
  const url = options.documentId ? `/api/documents/${options.documentId}/query` : "/api/query";
  const response = await fetch(url, {
    method: "POST", cache: "no-store",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ question: options.question }),
    signal: options.signal,
  });
  const data = await response.json() as { error?: { message?: string } } & Answer;
  if (!response.ok) throw new Error(data.error?.message ?? "问答请求未完成，请稍后重试。");
  return data;
}

export function AnswerView({ answer, onJump, label }: { answer: Answer; onJump: (citation: Citation) => void; label?: string }) {
  const showFiles = showsReferencedFiles(answer.citations);
  return <div className="qa-answer">
    {label ? <p className="qa-answer-scope">提问范围 · {label}</p> : null}
    {answer.found && answer.answer ? <pre>{answer.answer}</pre> : <p className="qa-not-found">未找到</p>}
    {showFiles ? <ul className="qa-citations">{answer.citations.map((citation) => {
      const page = citation.pageNumber;
      return <li key={`${citation.documentId}-${page}-${citation.chunkIndex}`}>
        <button type="button" className="qa-citation" onClick={() => onJump(citation)}
          aria-label={`打开 ${citation.filename} 第 ${page} 页`}>
          <span className="qa-citation-file">{citation.filename}</span><span>第 {page} 页</span>
        </button>
      </li>;
    })}</ul> : null}
  </div>;
}

// 单份资料内提问（documentId 有值）与跨资料库提问（无值）共用同一套交互：
// 提交问题 → 展示带出处的答案 → 点出处跳转到对应资料的对应页。
export function QuestionPanel({ documentId, documentName, onJump, question, onQuestionChange }: {
  documentId?: string;
  documentName?: string;
  onJump: (citation: Citation) => void;
  question?: string;
  onQuestionChange?: (value: string) => void;
}) {
  const [localQuestion, setLocalQuestion] = useState("");
  const value = question ?? localQuestion;
  const [answer, setAnswer] = useState<Answer | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const action = useRef<AbortController | null>(null);

  function change(next: string) {
    if (onQuestionChange) onQuestionChange(next);
    else setLocalQuestion(next);
  }
  async function submit() {
    if (busy || !canAsk(value)) return;
    const controller = new AbortController();
    action.current = controller;
    setBusy(true); setError(""); setAnswer(null);
    try {
      const result = await askQuestion({
        question: value.trim(), documentId,
        signal: AbortSignal.any([controller.signal, AbortSignal.timeout(30000)]),
      });
      if (!controller.signal.aborted) setAnswer(result);
    } catch (failure) {
      if (!controller.signal.aborted) setError(failure instanceof Error ? failure.message : "问答请求未完成，请稍后重试。");
    } finally {
      if (!controller.signal.aborted) setBusy(false);
    }
  }
  return <section className="qa-panel" aria-label={documentName ? "针对这份资料提问" : "跨资料库提问"}>
    <form className="qa-form" onSubmit={(event) => { event.preventDefault(); void submit(); }}>
      <label htmlFor={documentId ? `qa-question-${documentId}` : "qa-question-all"}>
        {documentName ? `针对「${documentName}」提问` : "跨资料库提问"}
      </label>
      <div className="qa-input">
        <input id={documentId ? `qa-question-${documentId}` : "qa-question-all"} type="text"
          value={value} maxLength={MAX_QUESTION_CHARS} disabled={busy}
          placeholder="用一句话提问，回答会标出文件名与页码"
          onChange={(event) => change(event.target.value)} />
        <button className="primary-button" type="submit" disabled={busy || !canAsk(value)}>{busy ? "提问中…" : "提问"}</button>
      </div>
      <p className="qa-hint">只依据已解析的资料作答；查不到会明确回「未找到」，不编造。</p>
    </form>
    {error ? <p className="preview-note warning" role="alert">{error}</p> : null}
    {answer ? <AnswerView answer={answer} onJump={onJump} label={documentName} /> : null}
  </section>;
}
