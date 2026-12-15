import type { DocumentView } from "../documents/types";
import { parseLabel } from "../parsing/labels";
import { documentMetaLine, TOOL_SENTINEL, type ToolSpec } from "./policy";
import type { RetrievedChunk } from "./retrieval";

// 有界取数：一次提问最多让模型再取数两轮，避免无休止调用。
export const TOOL_MAX_CALLS = 2;
export const TOOL_QUERY_MAX_CHARS = 200;
export const TOOL_SNIPPET_MAX_CHARS = 200;
export const TOOL_READ_MAX_CHARS = 1200;

export type ToolArgs = Record<string, unknown>;
export type ToolCall = { name: string; args: ToolArgs };

// 工具只依赖三类数据能力：列清单、检索片段、读某一页。全部只返回数据，不产出成品答案。
export type ToolDeps = {
  listDocuments: () => Promise<DocumentView[]>;
  search: (input: { query: string; filename?: string }) => Promise<RetrievedChunk[]>;
  read: (input: { documentId: string; pageNumber: number }) => Promise<string | null>;
};

export type Tool = ToolSpec & { run: (args: ToolArgs) => Promise<string> };

function clamp(text: string, max: number) {
  const chars = [...text];
  return chars.length > max ? `${chars.slice(0, max).join("")}…` : text;
}

function text(value: unknown, max: number) {
  return typeof value === "string" ? clamp(value.trim(), max) : "";
}

function flatten(text: string) {
  return text.trim().replace(/\s+/g, " ");
}

// 依据文件名定位资料：先精确匹配，再退化为大小写不敏感包含，避免模型写错大小写或漏后缀。
export function resolveDocument(documents: readonly DocumentView[], filename: string): DocumentView | null {
  const name = filename.trim().toLowerCase();
  if (!name) return null;
  return documents.find((document) => document.filename.toLowerCase() === name)
    ?? documents.find((document) => document.filename.toLowerCase().includes(name))
    ?? null;
}

// 四个原子取数工具：只返回数据，任何时候都不把整篇文档塞进上下文。
export function createTools(deps: ToolDeps): Tool[] {
  return [
    {
      name: "documents.list",
      description: "列出可见资料的元数据（文件名 / 类型 / 解析状态 / 页数），可选按类型过滤",
      args: '{ "type"?: string }',
      async run(args) {
        const documents = await deps.listDocuments();
        const type = text(args.type, 16);
        const filtered = type ? documents.filter((document) => document.documentType === type) : documents;
        if (!filtered.length) return type ? `没有「${type}」类型的资料。` : "资料库为空。";
        return filtered.map((document) => `- ${documentMetaLine(document)}`).join("\n");
      },
    },
    {
      name: "documents.search",
      description: "按关键词检索正文，返回命中片段（文件名 + 页码 + 片段），可用 filename 限定某一份资料",
      args: '{ "query": string, "filename"?: string }',
      async run(args) {
        const query = text(args.query, TOOL_QUERY_MAX_CHARS);
        if (!query) return "参数缺少 query。";
        const filename = text(args.filename, TOOL_QUERY_MAX_CHARS);
        const chunks = await deps.search({ query, filename: filename || undefined });
        if (!chunks.length) return "没有命中的片段。";
        return chunks.map((chunk, index) => `[${index + 1}] ${chunk.filename} 第${chunk.pageNumber}页：${clamp(flatten(chunk.text), TOOL_SNIPPET_MAX_CHARS)}`).join("\n");
      },
    },
    {
      name: "documents.read",
      description: "读取某一份资料某一页的正文（需已知文件名与页码），只返回该页文本的一部分",
      args: '{ "filename": string, "pageNumber": number }',
      async run(args) {
        const filename = text(args.filename, TOOL_QUERY_MAX_CHARS);
        const pageNumber = Number(args.pageNumber);
        if (!filename || !Number.isInteger(pageNumber) || pageNumber < 1 || pageNumber > 200) return "参数缺少 filename 或 pageNumber 非法。";
        const document = resolveDocument(await deps.listDocuments(), filename);
        if (!document) return `没有找到名为「${filename}」的资料。`;
        const body = await deps.read({ documentId: document.id, pageNumber });
        if (!body) return `${document.filename} 第${pageNumber}页没有可读正文。`;
        return `${document.filename} 第${pageNumber}页：\n${clamp(body, TOOL_READ_MAX_CHARS)}`;
      },
    },
    {
      name: "documents.aggregate",
      description: "按维度统计资料数量，groupBy 取 type（资料类型）或 parseStatus（解析状态）",
      args: '{ "groupBy": "type" | "parseStatus" }',
      async run(args) {
        const documents = await deps.listDocuments();
        const byStatus = args.groupBy === "parseStatus";
        const counts = new Map<string, number>();
        for (const document of documents) {
          const key = byStatus ? parseLabel(document.parseStatus) : document.documentType ?? "未分类";
          counts.set(key, (counts.get(key) ?? 0) + 1);
        }
        if (!counts.size) return "资料库为空。";
        return [...counts.entries()].map(([key, count]) => `${key}：${count} 份`).join("\n");
      },
    },
  ];
}

// 解析模型的取数请求：整条回复以标记开头且其后是合法 JSON 才认为是一次取数。
export function parseToolCall(answer: string | null): ToolCall | null {
  if (!answer) return null;
  const line = answer.trim();
  if (!line.startsWith(TOOL_SENTINEL)) return null;
  try {
    const parsed = JSON.parse(line.slice(TOOL_SENTINEL.length).trim()) as { name?: unknown; args?: unknown };
    if (typeof parsed.name !== "string") return null;
    const args = parsed.args && typeof parsed.args === "object" && !Array.isArray(parsed.args) ? parsed.args as ToolArgs : {};
    return { name: parsed.name, args };
  } catch {
    return null;
  }
}

// 执行一次取数：未知工具或工具异常都收敛为一段说明文本，绝不让工具错误打断整轮问答。
export async function executeTool(tools: readonly Tool[], call: ToolCall): Promise<string> {
  const tool = tools.find((item) => item.name === call.name);
  if (!tool) return `没有名为 ${call.name} 的工具。`;
  try {
    return await tool.run(call.args);
  } catch {
    return `工具 ${call.name} 执行失败。`;
  }
}
