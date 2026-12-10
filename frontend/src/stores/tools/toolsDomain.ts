// stores/tools/toolsDomain.ts — 工具域模型层(从 useToolsStore 拆出的纯函数/类型/映射):
// - 工具行映射(GET /api/tools 的 snake_case → camelCase 视图;exec/deferred/calls 全保留)
// - 自定义工具草稿校验(镜像 server customtool.go:key 规则/kind 白名单/http 必须带 properties 的 schema)
// - 草稿 → 请求体(schemaText 解析为 JSON 对象)
// server 契约(server/customtool.go + db/tools.go,已 grep 核实)详见 useToolsStore.ts 头注释。
import { ApiError } from "../../lib/api";

/** 自定义工具类型(server customToolReq.Kind;shell 为 bash 环境声明,无可执行内容)。 */
export type ToolKind = "shell" | "command" | "script" | "http";

export const TOOL_KINDS: ToolKind[] = ["shell", "command", "script", "http"];

/** 镜像 server reToolKey(= reAgentKey):小写字母开头,仅小写字母/数字/下划线。 */
export const TOOL_KEY_RE = /^[a-z][a-z0-9_]*$/;

// ---- 类型(camelCase 视图)----

/** 工具行(db.Tool;calls 为运行时账本聚合,不入库)。 */
export interface ToolInfo {
  key: string;
  system: boolean;
  description: string;
  schema: unknown;
  agents: string[];
  enabled: boolean;
  kind: string; // builtin | command | script | http | shell
  /** 自定义工具执行规格(kind!=builtin;builtin 恒 null) */
  exec: Record<string, unknown> | null;
  deferred: boolean;
  calls: number;
}

/** 绑定/可见性勾选用的 agent 选项(GET /api/agents 行的最小子集)。 */
export interface AgentOption {
  id: string;
  key: string;
  name: string;
}

/** 自定义工具表单草稿(exec 由表单按 kind 构造;schemaText 为 JSON 文本)。 */
export interface CustomToolDraft {
  key: string;
  description: string;
  kind: ToolKind;
  schemaText: string;
  agents: string[];
  enabled: boolean;
  deferred: boolean;
  exec: Record<string, unknown>;
}

/** 测试面板结果(server pgTestCustomTool → {output,is_error})。 */
export interface ToolTestResult {
  output: string;
  isError: boolean;
}

// ---- 原始 payload(snake_case)----

export interface RawTool {
  key?: string;
  system?: boolean;
  description?: string;
  schema?: unknown;
  agents?: string[];
  enabled?: boolean;
  kind?: string;
  exec?: unknown;
  deferred?: boolean;
  calls?: number;
}

export interface RawAgentOption {
  id?: string | number;
  key?: string;
  name?: string;
}

// ---- 映射 ----

export function mapTool(t: RawTool): ToolInfo {
  return {
    key: t.key ?? "",
    system: !!t.system,
    description: t.description ?? "",
    schema: t.schema,
    agents: t.agents ?? [],
    enabled: !!t.enabled,
    kind: t.kind ?? "builtin",
    exec: t.exec != null && typeof t.exec === "object" ? (t.exec as Record<string, unknown>) : null,
    deferred: !!t.deferred,
    calls: t.calls ?? 0,
  };
}

export function mapAgentOption(a: RawAgentOption): AgentOption {
  return { id: String(a.id ?? ""), key: a.key ?? "", name: a.name ?? "" };
}

// ---- 草稿校验 / 请求体 ----

/** schemaText → {schema}(空文本 = {});非法 JSON → {error}。 */
function parseSchema(text: string): { schema?: unknown; error?: string } {
  const t = text.trim();
  if (!t) return { schema: {} };
  try {
    return { schema: JSON.parse(t) };
  } catch {
    return { error: "参数 Schema 不是合法 JSON" };
  }
}

/** 客户端预校验(镜像 server pgCreateCustomTool/pgUpdateCustomTool);返回 "" 表示通过。 */
export function validateCustomDraft(d: CustomToolDraft, isNew: boolean): string {
  if (isNew && !TOOL_KEY_RE.test(d.key.trim())) {
    return "key 需小写字母开头，仅含小写字母/数字/下划线";
  }
  if (!TOOL_KINDS.includes(d.kind)) {
    return "kind 需为 command / script / http / shell";
  }
  const parsed = parseSchema(d.schemaText);
  if (parsed.error) return parsed.error;
  if (d.kind === "http") {
    const props = (parsed.schema as { properties?: Record<string, unknown> } | undefined)?.properties;
    if (!props || Object.keys(props).length === 0) {
      return "http 工具必须提供参数 JSON Schema(不能留空)";
    }
  }
  return "";
}

/**
 * 草稿 → POST/PUT body(key 由调用方决定是否带上;PUT 的 key 由路径决定,不带)。
 * schemaText 非法 JSON 时 schema 为 undefined —— 但校验先行,正常流程不会出现。
 */
export function toolBodyFrom(d: CustomToolDraft): Record<string, unknown> {
  const parsed = parseSchema(d.schemaText);
  return {
    description: d.description,
    schema: parsed.error ? undefined : parsed.schema ?? {},
    agents: d.agents,
    enabled: d.enabled,
    kind: d.kind,
    exec: d.exec,
    deferred: d.deferred,
  };
}

// ---- 检索 ----

/** 客户端检索:key/描述/绑定 agent 子串命中(大小写不敏感)。 */
export function filterTools(items: ToolInfo[], query: string): ToolInfo[] {
  const q = query.trim().toLowerCase();
  if (!q) return items;
  return items.filter((t) =>
    [t.key, t.description, t.agents.join(" ")].join(" ").toLowerCase().includes(q),
  );
}

export function errorMessage(e: unknown, fallback: string): string {
  return e instanceof ApiError ? e.message : fallback;
}
