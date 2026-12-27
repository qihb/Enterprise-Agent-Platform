import type { ToolDefinition } from "../../adapters/llm/types";
import type { DocumentView } from "../documents/types";
import { locatorText, parseLabel, unitLabel } from "../parsing/labels";
import { MAX_BLOCKS } from "../parsing/types";
import { documentMetaLine } from "./policy";
import type { RetrievedChunk } from "./retrieval";

// 有界取数：一次提问最多让模型再取数两轮，避免无休止调用。
export const TOOL_MAX_CALLS = 2;
export const TOOL_QUERY_MAX_CHARS = 200;
export const TOOL_SNIPPET_MAX_CHARS = 200;
export const TOOL_READ_MAX_CHARS = 1200;

export type ToolArgs = Record<string, unknown>;
// 原生协议下的取数请求：由 assistant.tool_calls 提供 id / name / 参数 JSON 串。
export type ToolRequest = { id: string; name: string; arguments: string };

// 工具只依赖三类数据能力：列清单、检索片段、读某一块。全部只返回数据，不产出成品答案。
// 名称需满足 OpenAI function 命名规则（[a-zA-Z0-9_-]{1,64}），故用下划线而非点号。
export type ToolDeps = {
  listDocuments: () => Promise<DocumentView[]>;
  search: (input: { query: string; filename?: string }) => Promise<RetrievedChunk[]>;
  read: (input: { documentId: string; blockIndex: number }) => Promise<string | null>;
};

export type Tool = {
  name: string;
  description: string;
  parameters: Record<string, unknown>;
  run: (args: ToolArgs) => Promise<string>;
};

// 声明为 OpenAI 原生 tools 参数；实现细节（SQL / 加密）不进提示。
export function toolDefinitions(tools: readonly Tool[]): ToolDefinition[] {
  return tools.map((tool) => ({
    type: "function" as const,
    function: { name: tool.name, description: tool.description, parameters: tool.parameters },
  }));
}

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
      name: "documents_list",
      description: "列出可见资料的元数据（文件名 / 类型 / 解析状态 / 页数），可选按类型过滤",
      parameters: {
        type: "object",
        properties: { type: { type: "string", description: "按资料类型过滤，可省略" } },
        additionalProperties: false,
      },
      async run(args) {
        const documents = await deps.listDocuments();
        const type = text(args.type, 16);
        const filtered = type ? documents.filter((document) => document.documentType === type) : documents;
        if (!filtered.length) return type ? `没有「${type}」类型的资料。` : "资料库为空。";
        return filtered.map((document) => `- ${documentMetaLine(document)}`).join("\n");
      },
    },
    {
      name: "documents_search",
      description: "按关键词检索正文，返回命中片段（文件名 + 定位 + 片段），可用 filename 限定某一份资料",
      parameters: {
        type: "object",
        properties: {
          query: { type: "string", description: "检索关键词或问题" },
          filename: { type: "string", description: "限定某一份资料的文件名，可省略" },
        },
        required: ["query"],
        additionalProperties: false,
      },
      async run(args) {
        const query = text(args.query, TOOL_QUERY_MAX_CHARS);
        if (!query) return "参数缺少 query。";
        const filename = text(args.filename, TOOL_QUERY_MAX_CHARS);
        const chunks = await deps.search({ query, filename: filename || undefined });
        if (!chunks.length) return "没有命中的片段。";
        return chunks.map((chunk, index) => `[${index + 1}] ${chunk.filename} ${locatorText(chunk)}：${clamp(flatten(chunk.text), TOOL_SNIPPET_MAX_CHARS)}`).join("\n");
      },
    },
    {
      name: "documents_read",
      description: "读取某一份资料某一块的正文（需已知文件名与块的序号），只返回该块文本的一部分",
      parameters: {
        type: "object",
        properties: {
          filename: { type: "string", description: "资料文件名" },
          blockIndex: { type: "integer", minimum: 1, maximum: MAX_BLOCKS, description: "块序号（页块为页码，段落块为段序）" },
        },
        required: ["filename", "blockIndex"],
        additionalProperties: false,
      },
      async run(args) {
        const filename = text(args.filename, TOOL_QUERY_MAX_CHARS);
        const blockIndex = Number(args.blockIndex);
        if (!filename || !Number.isInteger(blockIndex) || blockIndex < 1 || blockIndex > MAX_BLOCKS) return "参数缺少 filename 或 blockIndex 非法。";
        const document = resolveDocument(await deps.listDocuments(), filename);
        if (!document) return `没有找到名为「${filename}」的资料。`;
        const unit = unitLabel(document.sourceType).one;
        const body = await deps.read({ documentId: document.id, blockIndex });
        if (!body) return `${document.filename} 第${blockIndex}${unit}没有可读正文。`;
        return `${document.filename} 第${blockIndex}${unit}：\n${clamp(body, TOOL_READ_MAX_CHARS)}`;
      },
    },
    {
      name: "documents_aggregate",
      description: "按维度统计资料数量，groupBy 取 type（资料类型）或 parseStatus（解析状态）",
      parameters: {
        type: "object",
        properties: { groupBy: { type: "string", enum: ["type", "parseStatus"], description: "统计维度" } },
        required: ["groupBy"],
        additionalProperties: false,
      },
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

// 执行一次原生取数：解析参数 JSON（容错），未知工具或异常都收敛为一段说明文本，绝不让取数打断整轮问答。
export async function runToolCall(tools: readonly Tool[], request: ToolRequest): Promise<string> {
  const tool = tools.find((item) => item.name === request.name);
  if (!tool) return `没有名为 ${request.name} 的工具。`;
  let args: ToolArgs = {};
  const raw = request.arguments.trim();
  if (raw) {
    try {
      const parsed = JSON.parse(raw) as unknown;
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) args = parsed as ToolArgs;
    } catch { args = {}; }
  }
  try {
    return await tool.run(args);
  } catch {
    return `工具 ${request.name} 执行失败。`;
  }
}
