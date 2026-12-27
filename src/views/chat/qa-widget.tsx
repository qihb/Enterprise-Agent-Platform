"use client";

import { useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { Loader2, MessageCircle, Plus, Send, Trash2, X } from "lucide-react";
import { AnswerView, askQuestion, canAsk, MAX_QUESTION_CHARS, STAGE_TEXT, type Answer, type Citation } from "../documents/qa-panel";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { cn } from "@/lib/utils";

// 服务端记忆里的一条消息（与 /api/chat/messages 返回一致），用于还原窗口。
export type StoredMessage = {
  id: string;
  role: "user" | "assistant";
  content: string;
  citations: Citation[] | null;
};

// 会话列表里的一条（与 /api/chat/sessions 返回一致）。
export type ChatSessionInfo = {
  id: string;
  title: string;
  updatedAt: string;
  messageCount: number;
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

// 会话列表里的更新时间按本地时区展示到分钟。
export function timeLabel(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "";
  return date.toLocaleString("zh-CN", { month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" });
}

async function fetchSessions(): Promise<ChatSessionInfo[]> {
  const response = await fetch("/api/chat/sessions", { cache: "no-store" });
  const data = await response.json() as { sessions?: ChatSessionInfo[]; error?: { message?: string } };
  if (!response.ok) throw new Error(data.error?.message ?? "历史会话读取失败。");
  return data.sessions ?? [];
}

async function createSession(): Promise<ChatSessionInfo> {
  const response = await fetch("/api/chat/sessions", { method: "POST" });
  const data = await response.json() as { session?: ChatSessionInfo; error?: { message?: string } };
  if (!response.ok || !data.session) throw new Error(data.error?.message ?? "新建对话未完成，请稍后重试。");
  return data.session;
}

async function fetchMessages(sessionId: string | null): Promise<{ sessionId: string | null; messages: StoredMessage[] }> {
  const query = sessionId ? `?sessionId=${encodeURIComponent(sessionId)}` : "";
  const response = await fetch(`/api/chat/messages${query}`, { cache: "no-store" });
  const data = await response.json() as { sessionId?: string | null; messages?: StoredMessage[]; error?: { message?: string } };
  if (!response.ok) throw new Error(data.error?.message ?? "历史对话读取失败。");
  return { sessionId: data.sessionId ?? null, messages: data.messages ?? [] };
}

async function removeSession(id: string): Promise<void> {
  const response = await fetch(`/api/chat/sessions/${encodeURIComponent(id)}`, { method: "DELETE" });
  const data = await response.json() as { error?: { message?: string } };
  if (!response.ok) throw new Error(data.error?.message ?? "删除会话未完成，请稍后重试。");
}

// 全站右下角的资料库问答窗口：收起时是一个圆形入口，展开后是聊天窗口。
// 对话按登录用户存在服务端并支持多会话，刷新、关窗重开、切页都会重新拉取恢复。
export function QaWidget() {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [entries, setEntries] = useState<WidgetEntry[]>([]);
  const [draft, setDraft] = useState("");
  const [busy, setBusy] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [streamText, setStreamText] = useState("");
  const [stage, setStage] = useState("");
  const [sessionId, setSessionId] = useState<string | null>(null);
  const [sessions, setSessions] = useState<ChatSessionInfo[]>([]);
  const [confirming, setConfirming] = useState<string | null>(null);
  const pulled = useRef(false);
  const counter = useRef(0);
  const action = useRef<AbortController | null>(null);

  function nextKey() {
    counter.current += 1;
    return `local-${counter.current}`;
  }

  async function loadSessions() {
    try { setSessions(await fetchSessions()); } catch { /* 列表拉取失败不打断对话 */ }
  }

  // 切换会话：载入该会话消息并记下当前会话编号。
  async function openSession(id: string | null) {
    setLoading(true); setError(""); setConfirming(null);
    try {
      const loaded = await fetchMessages(id);
      setEntries(chatEntriesFrom(loaded.messages));
      setSessionId(loaded.sessionId);
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : "历史对话读取失败。");
    } finally { setLoading(false); }
  }

  // 首次展开恢复最近一次活跃的会话；没有历史则停在空白新会话。
  async function expand() {
    setOpen(true);
    if (pulled.current || loading) return;
    pulled.current = true;
    setLoading(true); setError("");
    try {
      const list = await fetchSessions();
      setSessions(list);
      const latest = list[0];
      if (!latest) { setEntries([]); setSessionId(null); return; }
      const loaded = await fetchMessages(latest.id);
      setEntries(chatEntriesFrom(loaded.messages));
      setSessionId(loaded.sessionId);
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : "历史对话读取失败。");
    } finally { setLoading(false); }
  }

  // 新建空白会话：不再清空旧会话记录。
  async function newSession() {
    if (busy) return;
    setError("");
    try {
      const created = await createSession();
      setSessionId(created.id);
      setEntries([]);
      setConfirming(null);
      await loadSessions();
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : "新建对话未完成，请稍后重试。");
    }
  }

  // 删除单条会话；删的是当前会话时自动切到下一条或进入空白新对话。
  async function dropSession(id: string) {
    setConfirming(null); setError("");
    try {
      await removeSession(id);
      const remaining = sessions.filter((session) => session.id !== id);
      setSessions(remaining);
      if (sessionId === id) {
        const next = remaining[0];
        if (next) await openSession(next.id);
        else { setEntries([]); setSessionId(null); }
      }
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : "删除会话未完成，请稍后重试。");
    }
  }

  async function submit() {
    if (busy || !canAsk(draft)) return;
    const asked = draft.trim();
    const controller = new AbortController();
    action.current = controller;
    setBusy(true); setError(""); setDraft(""); setStreamText(""); setStage("");
    setEntries((previous) => [...previous, { key: nextKey(), role: "user", text: asked, answer: null }]);
    try {
      const result = await askQuestion({
        question: asked, sessionId, signal: controller.signal,
        onStatus: (next) => setStage(next),
        onDelta: (delta) => setStreamText((previous) => previous + delta),
      });
      if (controller.signal.aborted) return;
      setSessionId(result.sessionId ?? sessionId);
      setEntries((previous) => [...previous,
        { key: nextKey(), role: "assistant", text: result.answer ?? "", answer: result }]);
      await loadSessions();
    } catch (failure) {
      if (!controller.signal.aborted) setError(failure instanceof Error ? failure.message : "问答请求未完成，请稍后重试。");
    } finally { if (!controller.signal.aborted) setBusy(false); setStreamText(""); setStage(""); }
  }

  // 出处跳转：带上资料与块序号，资料库页读取参数后就地打开对应资料块。
  function jump(citation: Citation) {
    setOpen(false);
    router.push(`/?doc=${encodeURIComponent(citation.documentId)}&page=${citation.blockIndex}`);
  }

  if (!open) {
    return <Button type="button" variant="default" size="icon-lg" aria-label="打开资料库问答"
      className="fixed right-6 bottom-6 z-40 !size-12 rounded-full shadow-lg max-[640px]:right-4 max-[640px]:bottom-4"
      onClick={() => void expand()}>
      <MessageCircle />
    </Button>;
  }

  return <section
    className="fixed right-6 bottom-6 z-40 flex h-[600px] max-h-[calc(100dvh-3rem)] w-[760px] max-w-[calc(100vw-3rem)] flex-col overflow-hidden rounded-xl border border-border bg-card shadow-xl max-[820px]:inset-x-4 max-[820px]:w-auto"
    aria-label="资料库问答窗口">
    <div className="flex min-h-0 flex-1">
      {/* 左侧：历史会话列表，固定在左并独立滚动，点选即切换右侧对话 */}
      <aside className="flex w-[220px] shrink-0 flex-col border-r border-border bg-surface-muted/60 max-[820px]:w-[150px]" aria-label="历史会话列表">
        <div className="flex items-center justify-between gap-2 border-b border-border px-3 py-3">
          <strong className="text-[13px]">历史会话</strong>
          <Button type="button" variant="ghost" size="icon-sm" aria-label="新建对话" disabled={busy}
            onClick={() => void newSession()}>
            <Plus />
          </Button>
        </div>
        <div className="flex flex-1 flex-col gap-1 overflow-y-auto px-2 py-2">
          {!sessions.length
            ? <p className="px-2 py-1 text-[12px] leading-relaxed text-ink-muted">还没有历史会话，点右上角「+」开始一条吧。</p>
            : sessions.map((session) => <div key={session.id}
              className={cn("flex items-center gap-1 rounded-lg px-2 py-2",
                session.id === sessionId ? "bg-primary-soft" : "hover:bg-surface-muted")}>
              <button type="button" className="flex min-w-0 flex-1 flex-col gap-0.5 text-left" disabled={busy}
                onClick={() => void openSession(session.id)} aria-label={`切换到会话 ${session.title}`}>
                <span className={cn("truncate text-[13px]", session.id === sessionId ? "font-medium text-primary" : "text-ink")}>{session.title}</span>
                <span className="text-[11px] text-ink-muted">{timeLabel(session.updatedAt)} · {session.messageCount} 条</span>
              </button>
              {confirming === session.id
                ? <div className="flex shrink-0 items-center gap-1">
                  <Button type="button" variant="destructive" size="xs" onClick={() => void dropSession(session.id)}>删除</Button>
                  <Button type="button" variant="ghost" size="xs" onClick={() => setConfirming(null)}>取消</Button>
                </div>
                : <Button type="button" variant="ghost" size="icon-sm" className="shrink-0 text-subtle"
                  aria-label={`删除会话 ${session.title}`} disabled={busy}
                  onClick={() => setConfirming(session.id)}>
                  <Trash2 />
                </Button>}
            </div>)}
        </div>
      </aside>

      {/* 右侧：当前会话的对话内容与提问框 */}
      <div className="flex min-w-0 flex-1 flex-col">
        <header className="flex items-center justify-between gap-2 border-b border-border px-4 py-3">
          <div className="flex min-w-0 flex-col leading-tight">
            <strong className="truncate text-[13px]">资料库问答</strong>
            <span className="truncate text-[11px] text-ink-muted">跨资料库提问 · 对话按你保存</span>
          </div>
          <Button type="button" variant="ghost" size="icon-sm" aria-label="收起问答窗口" onClick={() => setOpen(false)}>
            <X />
          </Button>
        </header>

        <div className="flex flex-1 flex-col gap-3 overflow-y-auto px-4 py-3" aria-live="polite">
          {loading ? <p className="text-sm text-ink-muted">正在读取历史对话…</p> : null}
          {!loading && !entries.length ? <p className="text-sm text-ink-muted">用一句话提问，回答会标出来源与出处；对话会为你保留。</p> : null}
          {entries.map((entry) => entry.role === "user"
            ? <p key={entry.key} className="ml-auto max-w-[85%] rounded-lg rounded-br-sm bg-primary px-3 py-2 text-sm text-primary-foreground">{entry.text}</p>
            : <div key={entry.key} className="rounded-lg border border-border bg-surface-muted px-3 py-2">
              {entry.answer ? <AnswerView answer={entry.answer} onJump={jump} /> : null}
            </div>)}
          {busy
            ? <div className="rounded-lg border border-border bg-surface-muted px-3 py-2" aria-live="polite">
              {streamText
                ? <pre className="whitespace-pre-wrap text-sm text-ink">{streamText}</pre>
                : <p className="flex items-center gap-2 text-sm text-ink-muted"><Loader2 className="size-4 animate-spin" />{STAGE_TEXT[stage] ?? "生成回答中…"}</p>}
            </div>
            : null}
        </div>

        <form className="flex flex-col gap-2 border-t border-border px-4 py-3" onSubmit={(event) => { event.preventDefault(); void submit(); }}>
          {error ? <Alert variant="destructive"><AlertDescription>{error}</AlertDescription></Alert> : null}
          <div className="flex items-center gap-2">
            <Input type="text" className="flex-1" value={draft} maxLength={MAX_QUESTION_CHARS} disabled={busy}
              aria-label="跨资料库提问输入框" placeholder="用一句话提问"
              onChange={(event) => setDraft(event.target.value)} />
            {busy
              ? <Button type="button" variant="outline" onClick={() => action.current?.abort()}>停止</Button>
              : <Button type="submit" size="icon" disabled={!canAsk(draft)} aria-label="发送问题"><Send /></Button>}
          </div>
        </form>
      </div>
    </div>
  </section>;
}
