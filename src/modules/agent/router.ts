import type { LlmProvider } from "../../adapters/llm/types";
import { capabilityCatalog } from "./catalog";
import { CLARIFY, DOCUMENTS_LIST, DOCUMENTS_QUERY, QA_ANSWER } from "./names";
import type { Capability, RouteDecision, Turn } from "./types";

// 显式状态问法：出现「解析/导入 + 状态/进度/情况」或「状态 + 怎么样」时，直接走元数据查询（省一次模型调用）。
const QUERY_PATTERNS = [
  /(解析|处理|导入|上传)\s*(状态|进度|情况)/,
  /(状态|进度)\s*(怎么样|如何|怎样)/,
];

// 「资料 + 清单类词」与「清单类词 + 资料」两种语序；跨标点不匹配，避免把一句话里的其他分句误判。
const LIST_PATTERNS = [
  /(文件|资料|文档)\s*(清单|列表|名单)/,
  /(有哪些|有什么|哪些|列出|列一下|几份|几个|多少份|多少个)[^，。？；!?]{0,6}?(文件|资料|文档|pdf)/i,
];

// 含解析状态词的问题不进「列出资料」快路径，交给模型区分成功 / 失败 / 数量。
const STATUS_WORDS = /(解析|正常|成功|失败|出错|报错|未解析|待解析|异常|状态|进度)/;

export const ROUTE_CONFIDENCE_MIN = 0.5;
const REWRITE_MAX_CHARS = 400;

// 规则快路径：命中即定能力；返回 null 表示交给模型判断。
export function fastPath(question: string): string | null {
  const text = question.trim();
  if (QUERY_PATTERNS.some((pattern) => pattern.test(text))) return DOCUMENTS_QUERY;
  if (STATUS_WORDS.test(text)) return null;
  if (LIST_PATTERNS.some((pattern) => pattern.test(text))) return DOCUMENTS_LIST;
  return null;
}

export type RouteOptions = { llm: LlmProvider | null; capabilities: readonly Capability[]; history?: readonly Turn[] };

// 路由：规则快路径优先；其余把「能力目录 + 最近对话」交给模型选意图，并允许结合历史改写指代。
export async function route(question: string, options: RouteOptions): Promise<RouteDecision> {
  const trimmed = question.trim();
  const fast = fastPath(trimmed);
  if (fast) return { capability: fast, params: {} };
  const candidates = options.capabilities.filter((capability) => capability.name !== CLARIFY);
  if (!options.llm || !candidates.length) return { capability: QA_ANSWER, params: {} };
  try {
    const text = await options.llm.complete(routerMessages(trimmed, candidates, options.history ?? []));
    return parseDecision(text, candidates) ?? { capability: CLARIFY, params: {} };
  } catch {
    // 路由器模型不可用：退回内容问答，至少仍能检索。
    return { capability: QA_ANSWER, params: {} };
  }
}

function routerMessages(question: string, candidates: readonly Capability[], history: readonly Turn[]) {
  const recent = history.slice(-6)
    .map((turn) => `${turn.role === "user" ? "问" : "答"}：${turn.content}`)
    .join("\n");
  const context = recent ? `最近对话：\n${recent}\n\n` : "";
  return [
    { role: "system" as const, content: ROUTER_SYSTEM },
    { role: "user" as const, content: `${context}能力目录：\n${capabilityCatalog(candidates)}\n\n用户问题：${question}` },
  ];
}

const ROUTER_SYSTEM = "你是企业资料助手的意图路由器。根据用户问题（必要时结合最近对话）完成两件事："
  + "1) 从能力目录中选一个最合适的；2) 若问题含指代（如「那第二份」「它」），改写成一个不依赖上下文、可独立检索的完整问题，否则原样返回。"
  + "params 只填能力目录里说明的参数，没有就留空对象 {}。"
  + '只输出一个 JSON 对象，形如 {"capability":"能力名","params":{},"confidence":0.9,"rewrite":"独立问题"}，不要输出解释或多余文字。'
  + "若都不合适，capability 用空字符串、confidence 用 0。";

// 解析并校验模型输出：非法 JSON、未知能力、过低置信度一律返回 null，由调用方降级为澄清。
export function parseDecision(text: string, candidates: readonly Capability[]): RouteDecision | null {
  const start = text.indexOf("{");
  const end = text.lastIndexOf("}");
  if (start < 0 || end <= start) return null;
  let raw: unknown;
  try { raw = JSON.parse(text.slice(start, end + 1)); } catch { return null; }
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const record = raw as { capability?: unknown; params?: unknown; confidence?: unknown; rewrite?: unknown };
  if (typeof record.capability !== "string") return null;
  const capability = record.capability.trim();
  if (!candidates.some((candidate) => candidate.name === capability)) return null;
  const confidence = typeof record.confidence === "number" ? record.confidence : 1;
  if (!(confidence >= ROUTE_CONFIDENCE_MIN)) return null;
  const params = record.params && typeof record.params === "object" && !Array.isArray(record.params)
    ? record.params as Record<string, unknown> : {};
  const rewrite = typeof record.rewrite === "string" ? [...record.rewrite.trim()].slice(0, REWRITE_MAX_CHARS).join("") : "";
  return rewrite ? { capability, params, rewrite } : { capability, params };
}
