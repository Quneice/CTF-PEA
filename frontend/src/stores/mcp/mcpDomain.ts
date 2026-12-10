// stores/mcp/mcpDomain.ts — MCP 域模型层(从 useMcpStore 拆出的纯函数/类型/映射):
// - db.MCPServer(snake_case raw)→ lib/types 的 McpServer 视图
// - 表单草稿校验(镜像 server pgSaveMCP 的隐含约束:name 必填;stdio 需 command;http/sse 需 url)
// - 草稿 → POST /api/mcp 请求体(argsText 按空白切、envText 逐行 KEY=VALUE 解析)
// server 契约(已 grep 核实)详见 useMcpStore.ts 头注释。
import { ApiError } from "../../lib/api";
import type { McpServer, McpTool } from "../../lib/types";

// ---- 类型 ----

/** 传输类型(server db.MCPServer.Transport;stdio=本地进程,http=Streamable,sse=旧版 SSE)。 */
export type McpTransport = "stdio" | "http" | "sse";

/** MCP 编辑/新建表单草稿(id=null 新建;argsText/envText 为文本形态)。 */
export interface McpFormDraft {
  id: number | null;
  name: string;
  transport: McpTransport;
  command: string;
  argsText: string;
  url: string;
  /** stdio:子进程环境变量;http/sse:请求头(每行 KEY=VALUE) */
  envText: string;
  /** http:跳过 TLS 证书校验(自签服务) */
  insecure: boolean;
  enabled: boolean;
  /** 该服务器只暴露这些 raw 工具名；空数组=全部工具。 */
  toolFilter?: string[];
}

/** 绑定/可见性勾选用的 agent 选项(GET /api/agents 行的最小子集)。 */
export interface AgentOption {
  id: string;
  key: string;
  name: string;
}

// ---- 原始 payload(snake_case,db.MCPServer)----

export interface RawMcpServer {
  id?: number;
  name?: string;
  transport?: string;
  command?: string;
  args?: unknown;
  env?: unknown;
  url?: string;
  enabled?: boolean;
  insecure?: boolean;
  tool_filter?: unknown;
  tools?: string[];
}

export interface RawAgentOption {
  id?: string | number;
  key?: string;
  name?: string;
}

// ---- 映射 ----

export function mapMcpServer(m: RawMcpServer): McpServer {
  return {
    id: m.id ?? 0,
    name: m.name ?? "",
    transport: (m.transport === "http" || m.transport === "sse" ? m.transport : "stdio") as McpTransport,
    command: m.command ?? "",
    args: Array.isArray(m.args) ? (m.args as string[]) : [],
    env: m.env != null && typeof m.env === "object" && !Array.isArray(m.env) ? (m.env as Record<string, string>) : {},
    url: m.url ?? "",
    enabled: !!m.enabled,
    insecure: !!m.insecure,
    toolFilter: Array.isArray(m.tool_filter) ? m.tool_filter.filter((x): x is string => typeof x === "string") : [],
    tools: m.tools ?? [],
  };
}

export function mapAgentOption(a: RawAgentOption): AgentOption {
  return { id: String(a.id ?? ""), key: a.key ?? "", name: a.name ?? "" };
}

// ---- env/args 文本解析 ----

/** parseEnvText 解析「每行 KEY=VALUE」的文本(无 = 或键为空的行忽略;值可含 =)。 */
export function parseEnvText(text: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const line of text.split("\n")) {
    const t = line.trim();
    if (!t) continue;
    const i = t.indexOf("=");
    if (i > 0) {
      const key = t.slice(0, i).trim();
      if (key) out[key] = t.slice(i + 1).trim();
    }
  }
  return out;
}

/** kvToText 记录 → 每行 KEY=VALUE(编辑回填)。 */
export function kvToText(env: Record<string, string> | undefined): string {
  return Object.entries(env ?? {})
    .map(([k, v]) => `${k}=${v}`)
    .join("\n");
}

/** parseArgsText 按空白切分参数串(stdio args 一行空格分隔,上游同款)。 */
export function parseArgsText(text: string): string[] {
  const t = text.trim();
  return t ? t.split(/\s+/) : [];
}

// ---- 草稿校验 / 请求体 ----

/** 客户端预校验(返回 "" 表示通过)。 */
export function validateDraft(d: McpFormDraft): string {
  if (!d.name.trim()) return "名称不能为空";
  if (d.transport === "stdio" && !d.command.trim()) return "stdio 传输需填写启动命令";
  if (d.transport !== "stdio" && !d.url.trim()) return "请填写服务 URL";
  return "";
}

/**
 * 草稿 → POST /api/mcp 请求体(镜像 server pgSaveMCP 解码的 db.MCPServer)。
 * 远程模式(http/sse)command/args 恒空、env 即请求头;stdio 不涉及 insecure。
 */
export function draftToBody(d: McpFormDraft): Record<string, unknown> {
  const base = {
    id: d.id ?? 0,
    name: d.name.trim(),
    transport: d.transport,
    enabled: d.enabled,
    tool_filter: d.toolFilter ?? [],
  };
  if (d.transport === "stdio") {
    return { ...base, command: d.command.trim(), args: parseArgsText(d.argsText), env: parseEnvText(d.envText), url: "", insecure: false };
  }
  return { ...base, command: "", args: [], env: parseEnvText(d.envText), url: d.url.trim(), insecure: d.insecure };
}

/** 草稿回填:已有服务器 → 编辑表单初值。 */
export function serverToDraft(s: McpServer): McpFormDraft {
  return {
    id: s.id,
    name: s.name,
    transport: s.transport,
    command: s.command ?? "",
    argsText: (s.args ?? []).join(" "),
    url: s.url ?? "",
    envText: kvToText(s.env),
    insecure: !!s.insecure,
    enabled: s.enabled,
    toolFilter: s.toolFilter ?? [],
  };
}

/** 空草稿(新建;enabled 恒 true)。 */
export function emptyDraft(): McpFormDraft {
  return { id: null, name: "", transport: "stdio", command: "", argsText: "", url: "", envText: "", insecure: false, enabled: true, toolFilter: [] };
}

export function mapMcpTool(t: { name?: string; description?: string }): McpTool {
  return { name: t.name ?? "", description: t.description ?? "" };
}

export function errorMessage(e: unknown, fallback: string): string {
  return e instanceof ApiError ? e.message : fallback;
}
