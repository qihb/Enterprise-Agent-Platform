"use client";

import { Fragment, useRef, useState } from "react";
import { Loader2, Search } from "lucide-react";
import type { Reason } from "../../modules/agent/types";
import type { LocatorType } from "../../modules/parsing/types";
import { locatorText } from "../../modules/parsing/labels";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { cn } from "@/lib/utils";

// 与服务层 QUESTION_MAX_CHARS 保持一致，避免提交无效问题。
export const MAX_QUESTION_CHARS = 200;
// 与服务层 HISTORY_MAX_TURNS 保持一致，最多带最近若干轮。
const HISTORY_MAX_TURNS = 8;

export type AskTurn = { role: "user" | "assistant"; content: string };

export type Citation = {
  documentId: string;
  filename: string;
  blockIndex: number;
  locatorType: LocatorType;
  locatorLabel: string | null;
  chunkIndex: number;
  snippet: string;
};

export type Answer = {
  level: "l0" | "l1";
  found: boolean;
  answer: string | null;
  citations: Citation[];
  // 未获准外发资料的命中片段：仅本地展示，不随答案外发。
  localCitations?: Citation[];
  reason?: Reason;
  source?: string;
  externalBlocked?: boolean;
  // 实时查询结果：本轮流经只读业务接入取到的结构化卡片（业务正文不落库、不进知识索引）。
  business?: BusinessCard[];
};

// 业务只读取数的一次结果（与服务端 BusinessQueryResult 对齐）。
// ok 以外的取值统一展示「未查到可展示记录」，不透露记录是否存在。
export type BusinessCard = {
  serviceId: string;
  serviceName: string;
  operationName: string;
  description: string;
  status: "ok" | "not_found" | "denied" | "error" | "need_clarify";
  fields: Record<string, unknown>;
  queriedAt: string;
  // 契约标了「允许外发」时结果才随模型上下文外发；否则只出卡片。
  externalized: boolean;
  // 合成数据（模拟 OA）标记。
  synthetic: boolean;
  missingParameters?: readonly string[];
};

// 一次问答的最终结果；跨资料库问答额外带上实际使用的会话编号，供窗口续聊。
export type AskResult = Answer & { sessionId?: string };

// 问答阶段 → 人话提示，供等待态显示。
export const STAGE_TEXT: Record<string, string> = {
  rewriting: "理解问题中…",
  retrieving: "查阅资料中…",
  answering: "生成回答中…",
};

// 来源 → 人话标签。统一入口后不再区分「能力」，对外只报一个来源。
const SOURCE_LABEL: Record<string, string> = {
  "agent.ask": "资料库",
};

// 空结果按原因码给不同提示，避免一律「未找到」。
const EMPTY_TEXT: Record<Reason, string> = {
  found: "未找到",
  no_match: "没有找到相关资料，换个说法试试。",
  no_permission: "你没有查看这份资料的权限。",
  not_understood: "这个问题我没听懂，换个说法试试。",
  need_clarify: "需要更明确的问题。",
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

// 解析一条 SSE 帧：event: <name> 与 data: <json>，两者可各自多行。
function parseFrame(frame: string): { event: string; data: unknown } | null {
  let event = "message";
  let data = "";
  for (const line of frame.split("\n")) {
    if (line.startsWith("event:")) event = line.slice(6).trim();
    else if (line.startsWith("data:")) data += line.slice(5).trim();
  }
  if (!data) return null;
  try {
    return { event, data: JSON.parse(data) };
  } catch {
    return null;
  }
}

// 流式问答：逐字回调内容增量、按阶段回调状态，返回最终答案（含实际会话编号）。
export async function askQuestion(
  options: {
    question: string;
    documentId?: string;
    history?: AskTurn[];
    sessionId?: string | null;
    signal?: AbortSignal;
    onStatus?: (stage: string) => void;
    onDelta?: (delta: string) => void;
  },
): Promise<AskResult> {
  const url = options.documentId ? `/api/documents/${options.documentId}/query` : "/api/query";
  const response = await fetch(url, {
    method: "POST", cache: "no-store",
    headers: { "content-type": "application/json", accept: "text/event-stream" },
    body: JSON.stringify({
      question: options.question,
      history: options.history ?? [],
      sessionId: options.sessionId ?? undefined,
    }),
    signal: options.signal,
  });
  if (!response.ok || !response.body) {
    const data = await response.json().catch(() => null) as { error?: { message?: string } } | null;
    throw new Error(data?.error?.message ?? "问答请求未完成，请稍后重试。");
  }
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  let done: AskResult | null = null;
  while (true) {
    const { done: eof, value } = await reader.read();
    if (eof) break;
    buffer += decoder.decode(value, { stream: true });
    let sep = buffer.indexOf("\n\n");
    while (sep >= 0) {
      const frame = parseFrame(buffer.slice(0, sep));
      buffer = buffer.slice(sep + 2);
      sep = buffer.indexOf("\n\n");
      if (!frame) continue;
      if (frame.event === "status") options.onStatus?.((frame.data as { stage?: string }).stage ?? "");
      else if (frame.event === "delta") options.onDelta?.((frame.data as { text?: string }).text ?? "");
      else if (frame.event === "done") done = frame.data as AskResult;
      else if (frame.event === "error") throw new Error((frame.data as { message?: string }).message ?? "问答请求未完成，请稍后重试。");
    }
  }
  if (!done) throw new Error("问答请求未完成，请稍后重试。");
  return done;
}

const NO_VISIBLE_RECORD = "未查到可展示记录";

// 字段值收敛为可读文本；对象 / 数组序列化展示。
function fieldText(value: unknown): string {
  if (value === null || value === undefined) return "—";
  if (typeof value === "object") {
    try { return JSON.stringify(value); } catch { return String(value); }
  }
  return String(value);
}

// 查询时间按本地时区展示到秒（业务卡片需注明查询时间）。
function queryTime(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "";
  return date.toLocaleString("zh-CN", {
    month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit",
  });
}

// 实时查询区：每张卡片注明来源系统、查询时间与测试标识；无权与不存在统一显示「未查到可展示记录」。
export function BusinessCards({ results }: { results: readonly BusinessCard[] }) {
  return <section className="flex flex-col gap-2" aria-label="实时查询">
    <p className="font-mono text-[11px] tracking-[0.08em] text-ink-muted uppercase">实时查询</p>
    {results.map((result, index) => <div key={`${result.serviceId}-${result.operationName}-${index}`}
      className="flex flex-col gap-2 rounded-lg border border-border bg-surface-muted p-3">
      <div className="flex flex-wrap items-center gap-2">
        <strong className="text-[13px]">{result.serviceName}</strong>
        <span className="text-xs text-ink-muted">{result.description || result.operationName}</span>
        {result.synthetic ? <Badge variant="secondary">测试数据</Badge> : null}
        {result.status === "ok" && !result.externalized ? <Badge variant="outline">未随模型外发</Badge> : null}
      </div>
      {result.status === "ok"
        ? <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-sm">
          {Object.entries(result.fields).map(([key, value]) => <Fragment key={key}>
            <dt className="text-ink-muted">{key}</dt>
            <dd className="text-ink">{fieldText(value)}</dd>
          </Fragment>)}
        </dl>
        : <p className="text-sm text-ink-muted">{result.status === "need_clarify"
          ? `需要补充：${(result.missingParameters ?? []).join("、") || "更多信息"}`
          : result.status === "error" ? "该系统暂时不可用，请稍后重试。" : NO_VISIBLE_RECORD}</p>}
      <span className="text-[11px] text-ink-muted">来源系统 · {result.serviceName} · 查询时间 {queryTime(result.queriedAt)}</span>
    </div>)}
  </section>;
}

export function AnswerView({ answer, onJump, label }: { answer: Answer; onJump: (citation: Citation) => void; label?: string }) {
  const showFiles = showsReferencedFiles(answer.citations);
  const local = answer.localCitations ?? [];
  const source = answer.source ? SOURCE_LABEL[answer.source] ?? answer.source : null;
  const business = answer.business ?? [];
  return <div className="flex flex-col gap-3">
    {source ? <p className="font-mono text-[11px] tracking-[0.08em] text-ink-muted uppercase">来源 · {source}</p> : null}
    {answer.externalBlocked ? (
      <Alert>
        <AlertDescription>已启用本地合规回答 · 包含未批准外发或受限资料，未发送到外部模型</AlertDescription>
      </Alert>
    ) : null}
    {label ? <p className="text-xs text-ink-muted">提问范围 · {label}</p> : null}
    {/* 有业务取数时把答案分为「制度依据」与「实时查询」两区；否则维持原样。 */}
    {business.length ? <p className="font-mono text-[11px] tracking-[0.08em] text-ink-muted uppercase">制度依据</p> : null}
    {answer.answer
      ? <pre className="rounded-lg border border-border bg-surface-muted p-3 text-sm whitespace-pre-wrap text-ink">{answer.answer}</pre>
      : <p className="rounded-lg border border-dashed border-line-strong p-3 text-sm text-ink-muted">{EMPTY_TEXT[answer.reason ?? "found"]}</p>}
    {showFiles ? <ul className="flex flex-wrap gap-2">{answer.citations.map((citation) => {
      const where = locatorText(citation);
      return <li key={`${citation.documentId}-${citation.blockIndex}-${citation.chunkIndex}`}>
        <Button type="button" variant="outline" size="sm" onClick={() => onJump(citation)}
          aria-label={`打开 ${citation.filename} ${where}`}>
          <span className="font-medium">{citation.filename}</span>
          <span className="text-ink-muted">{where}</span>
        </Button>
      </li>;
    })}</ul> : null}
    {local.length ? <div className="flex flex-col gap-2 rounded-lg border border-dashed border-line-strong bg-surface-muted p-3">
      <p className="text-xs text-ink-muted">因权限未外发，以下片段仅本地展示（未发送到外部模型）：</p>
      <ul className="flex flex-col gap-3">{local.map((citation) => {
        const where = locatorText(citation);
        return <li key={`local-${citation.documentId}-${citation.blockIndex}-${citation.chunkIndex}`} className="flex flex-col gap-1">
          <p className="text-sm whitespace-pre-wrap text-ink">{citation.snippet}</p>
          <div className="flex items-center gap-2">
            <span className="text-xs text-ink-muted">{citation.filename} · {where}</span>
            <Button type="button" variant="outline" size="sm" onClick={() => onJump(citation)}
              aria-label={`打开 ${citation.filename} ${where}`}>打开资料</Button>
          </div>
        </li>;
      })}</ul>
    </div> : null}
    {business.length ? <BusinessCards results={business} /> : null}
  </div>;
}

// 单份资料内提问（documentId 有值）与跨资料库提问（无值）共用同一套交互：
// 提交问题 → 流式展示带来源与出处的答案 → 点出处跳转到对应资料的对应页。
// 连续追问时把最近几轮问答作为 history 一并提交，供服务端结合上下文判断意图；生成期间可随时停止。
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
  const [streamText, setStreamText] = useState("");
  const [stage, setStage] = useState("");
  const [turns, setTurns] = useState<AskTurn[]>([]);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const action = useRef<AbortController | null>(null);

  function change(next: string) {
    if (onQuestionChange) onQuestionChange(next);
    else setLocalQuestion(next);
  }
  async function submit() {
    if (busy || !canAsk(value)) return;
    const asked = value.trim();
    const controller = new AbortController();
    action.current = controller;
    setBusy(true); setError(""); setAnswer(null); setStreamText(""); setStage("");
    try {
      const result = await askQuestion({
        question: asked, documentId, history: turns.slice(-HISTORY_MAX_TURNS),
        signal: controller.signal,
        onStatus: (next) => setStage(next),
        onDelta: (delta) => setStreamText((previous) => previous + delta),
      });
      setAnswer(result);
      const appended: AskTurn[] = [
        { role: "user", content: asked },
        { role: "assistant", content: result.answer ?? "" },
      ];
      setTurns((previous) => [...previous, ...appended].slice(-HISTORY_MAX_TURNS));
    } catch (failure) {
      if (!controller.signal.aborted) setError(failure instanceof Error ? failure.message : "问答请求未完成，请稍后重试。");
    } finally {
      setBusy(false);
    }
  }
  return <section className="flex flex-col gap-3 rounded-xl border border-border bg-card p-4" aria-label={documentName ? "针对这份资料提问" : "跨资料库提问"}>
    <form className="flex flex-col gap-2" onSubmit={(event) => { event.preventDefault(); void submit(); }}>
      <Label htmlFor={documentId ? `qa-question-${documentId}` : "qa-question-all"} className="text-[13px]">
        {documentName ? `针对「${documentName}」提问` : "跨资料库提问"}
      </Label>
      <div className="flex items-center gap-2">
        <Input id={documentId ? `qa-question-${documentId}` : "qa-question-all"} type="text"
          className="flex-1" value={value} maxLength={MAX_QUESTION_CHARS} disabled={busy}
          placeholder="用一句话提问，回答会标出来源与出处"
          onChange={(event) => change(event.target.value)} />
        {busy
          ? <Button type="button" variant="outline" onClick={() => action.current?.abort()}>停止</Button>
          : <Button type="submit" disabled={!canAsk(value)}><Search />提问</Button>}
      </div>
      <p className={cn("text-xs text-ink-muted")}>只依据已解析的资料作答；答不上会说明原因，不编造。</p>
    </form>
    {error ? <Alert variant="destructive"><AlertDescription>{error}</AlertDescription></Alert> : null}
    {answer
      ? <AnswerView answer={answer} onJump={onJump} label={documentName} />
      : streamText || (busy && stage)
        ? <div className="rounded-lg border border-border bg-surface-muted p-3 text-sm" aria-live="polite">
          {streamText
            ? <pre className="whitespace-pre-wrap text-ink">{streamText}</pre>
            : <p className="flex items-center gap-2 text-ink-muted"><Loader2 className="size-4 animate-spin" />{STAGE_TEXT[stage] ?? "生成回答中…"}</p>}
        </div>
        : null}
  </section>;
}
