"use client";

import { useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { Loader2, MessageCircle, Send, X } from "lucide-react";
import { AnswerView, canAsk, MAX_QUESTION_CHARS, type Answer, type Citation } from "../documents/qa-panel";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";

// 服务端记忆里的一条消息（与 /api/chat/messages 返回一致），用于还原窗口。
export type StoredMessage = {
  id: string;
  role: "user" | "assistant";
  content: string;
  citations: Citation[] | null;
};

export type WidgetEntry = { key: string; role: "user" | "assistant"; text: string; answer: Answer | null };

// 还原的助手消息没有 live 结果里的来源与拦截标记，按「正文 + 引用」还原成 AnswerView 可渲染的答案。
export function answerFromMessage(content: string, citations: Citation[] | null): Answer {
  const text = content.trim();
  return { level: "l1", found: text.length > 0, answer: text || null, citations: citations ?? [] };
}

// 把服务端消息映射成窗口条目：问题走气泡，助手回复走 AnswerView（含可点出处）。
export function chatEntriesFrom(messages: readonly StoredMessage[]): WidgetEntry[] {
  return messages.map((message) => message.role === "user"
    ? { key: message.id, role: "user" as const, text: message.content, answer: null }
    : { key: message.id, role: "assistant" as const, text: message.content, answer: answerFromMessage(message.content, message.citations) });
}

// 跨资料库提问：历史由服务端按登录用户提供，这里只提交本次问题。
async function askCrossLibrary(question: string, signal: AbortSignal) {
  const response = await fetch("/api/query", {
    method: "POST", cache: "no-store",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ question }),
    signal,
  });
  const data = await response.json() as { error?: { message?: string } } & Answer;
  if (!response.ok) throw new Error(data.error?.message ?? "问答请求未完成，请稍后重试。");
  return data;
}

// 全站右下角的资料库问答窗口：收起时是一个圆形入口，展开后是聊天窗口。
// 对话按登录用户存在服务端，刷新、关窗重开、切页都会重新拉取恢复。
export function QaWidget() {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [entries, setEntries] = useState<WidgetEntry[]>([]);
  const [draft, setDraft] = useState("");
  const [busy, setBusy] = useState(false);
  const [resetting, setResetting] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const pulled = useRef(false);
  const counter = useRef(0);
  const action = useRef<AbortController | null>(null);

  function nextKey() {
    counter.current += 1;
    return `local-${counter.current}`;
  }

  // 首次展开拉取历史；已拉到过就不再重复请求。
  async function expand() {
    setOpen(true);
    if (pulled.current || loading) return;
    setLoading(true);
    setError("");
    try {
      const response = await fetch("/api/chat/messages", { cache: "no-store", signal: AbortSignal.timeout(10000) });
      const data = await response.json() as { messages?: StoredMessage[]; error?: { message?: string } };
      if (!response.ok) throw new Error(data.error?.message ?? "历史对话读取失败。");
      setEntries(chatEntriesFrom(data.messages ?? []));
      pulled.current = true;
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : "历史对话读取失败。");
    } finally { setLoading(false); }
  }

  async function submit() {
    if (busy || !canAsk(draft)) return;
    const asked = draft.trim();
    const controller = new AbortController();
    action.current = controller;
    setBusy(true); setError(""); setDraft("");
    setEntries((previous) => [...previous, { key: nextKey(), role: "user", text: asked, answer: null }]);
    try {
      const result = await askCrossLibrary(asked, AbortSignal.any([controller.signal, AbortSignal.timeout(30000)]));
      if (controller.signal.aborted) return;
      setEntries((previous) => [...previous,
        { key: nextKey(), role: "assistant", text: result.answer ?? "", answer: result }]);
    } catch (failure) {
      if (!controller.signal.aborted) setError(failure instanceof Error ? failure.message : "问答请求未完成，请稍后重试。");
    } finally { if (!controller.signal.aborted) setBusy(false); }
  }

  async function reset() {
    if (busy || resetting) return;
    setResetting(true); setError("");
    try {
      const response = await fetch("/api/chat/messages", { method: "DELETE", signal: AbortSignal.timeout(10000) });
      const data = await response.json() as { cleared?: boolean; error?: { message?: string } };
      if (!response.ok) throw new Error(data.error?.message ?? "新对话未完成，请稍后重试。");
      setEntries([]);
      pulled.current = true;
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : "新对话未完成，请稍后重试。");
    } finally { setResetting(false); }
  }

  // 出处跳转：带上资料与页码，资料库页读取参数后就地打开对应资料页。
  function jump(citation: Citation) {
    setOpen(false);
    router.push(`/?doc=${encodeURIComponent(citation.documentId)}&page=${citation.pageNumber}`);
  }

  if (!open) {
    return <Button type="button" variant="default" size="icon-lg" aria-label="打开资料库问答"
      className="fixed right-6 bottom-6 z-40 !size-12 rounded-full shadow-lg max-[640px]:right-4 max-[640px]:bottom-4"
      onClick={() => void expand()}>
      <MessageCircle />
    </Button>;
  }

  return <section
    className="fixed right-6 bottom-6 z-40 flex h-[560px] max-h-[calc(100dvh-3rem)] w-[380px] flex-col overflow-hidden rounded-xl border border-border bg-card shadow-xl max-[640px]:inset-x-4 max-[640px]:right-4 max-[640px]:bottom-4 max-[640px]:w-auto"
    aria-label="资料库问答窗口">
    <header className="flex items-center justify-between gap-2 border-b border-border px-4 py-3">
      <div className="flex flex-col leading-tight">
        <strong className="text-[13px]">资料库问答</strong>
        <span className="text-[11px] text-ink-muted">跨资料库提问 · 对话按你保存</span>
      </div>
      <div className="flex items-center gap-1">
        <Button type="button" variant="ghost" size="sm" disabled={resetting || busy} onClick={() => void reset()}>
          {resetting ? "清空中…" : "新对话"}
        </Button>
        <Button type="button" variant="ghost" size="icon-sm" aria-label="收起问答窗口" onClick={() => setOpen(false)}>
          <X />
        </Button>
      </div>
    </header>

    <div className="flex flex-1 flex-col gap-3 overflow-y-auto px-4 py-3" aria-live="polite">
      {loading ? <p className="text-sm text-ink-muted">正在读取历史对话…</p> : null}
      {!loading && !entries.length ? <p className="text-sm text-ink-muted">用一句话提问，回答会标出来源与出处；对话会为你保留。</p> : null}
      {entries.map((entry) => entry.role === "user"
        ? <p key={entry.key} className="ml-auto max-w-[85%] rounded-lg rounded-br-sm bg-primary px-3 py-2 text-sm text-primary-foreground">{entry.text}</p>
        : <div key={entry.key} className="rounded-lg border border-border bg-surface-muted px-3 py-2">
          {entry.answer ? <AnswerView answer={entry.answer} onJump={jump} /> : null}
        </div>)}
    </div>

    <form className="flex flex-col gap-2 border-t border-border px-4 py-3" onSubmit={(event) => { event.preventDefault(); void submit(); }}>
      {error ? <Alert variant="destructive"><AlertDescription>{error}</AlertDescription></Alert> : null}
      <div className="flex items-center gap-2">
        <Input type="text" className="flex-1" value={draft} maxLength={MAX_QUESTION_CHARS} disabled={busy}
          aria-label="跨资料库提问输入框" placeholder="用一句话提问"
          onChange={(event) => setDraft(event.target.value)} />
        <Button type="submit" size="icon" disabled={busy || !canAsk(draft)} aria-label="发送问题">
          {busy ? <Loader2 className="animate-spin" /> : <Send />}
        </Button>
      </div>
    </form>
  </section>;
}
