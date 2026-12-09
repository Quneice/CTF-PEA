// stores/agents/agentsDomain.ts — Agent 域模型层(从 useAgentsStore 拆出):
// 类型/常量/纯函数(body 映射与预校验)/snake_case 原始 payload 接口/DTO→camelCase 映射。
// server 契约已逐一 grep 核实(server/server.go 路由 + server/server_mgmt.go + server/triggers.go +
// db/config.go + db/triggers.go + db/tools.go):
// - AgentDTO:id 为数字串,列表附 mcp_count/skill_count/tool_count
// - GET /api/agents/{key} 返回 wrapup_prompt/wrapup_default/wrapup_max_turns(+_default)与
//   task_timeout_wrapup_* 全套(per-run 与任务级是两套配置)
// - PromptVersion JSON: {version,template_text,note,ts};PromptVar: {name,description,example,source}
// - 触发器仅自定义 agent(server/triggers.go);mainagent/goals 不展示轮次等字段(上游语义)
import { ApiError } from "../../lib/api";
import type { AgentProfile, AgentTrigger, SkillMeta } from "../../lib/types";

/** 流量工具受全局流量捕获开关门控(绑定可选,捕获关闭时不可用)。 */
export const TRAFFIC_TOOL_KEYS = new Set(["traffic_search", "traffic_get"]);

/** agent key 规则(镜像 server reAgentKey:小写字母开头,仅小写字母/数字/下划线)。 */
export const AGENT_KEY_RE = /^[a-z][a-z0-9_]*$/;

/** 阶段 worker 也可以从对话页直接选择(它们仍是 builtin worker 角色)。 */
export const PHASE_AGENT_KEYS = ["recon", "vuln_test", "exploit", "privesc", "lateral", "cleanup"] as const;

export function isPhaseAgentKey(key: string): boolean {
  return (PHASE_AGENT_KEYS as readonly string[]).includes(key);
}

/**
 * chat 页可选的 agent:自定义 agent、助手角色、以及六个阶段 worker。
 * goals/planner/mainagent/worker 等纯编排 builtin 仍不进 chat 选择器。
 */
export function isChatSelectableAgent(a: { key: string; role: string; builtin: boolean }): boolean {
  return !a.builtin || a.role === "assistant" || isPhaseAgentKey(a.key);
}

// ---- 类型(camelCase 视图)----

export interface PromptVar {
  name: string;
  description: string;
  example: string;
  source: string;
}

export interface PromptVersion {
  version: number;
  template: string;
  note: string;
  createdAt: string;
}

export interface LlmProfileOption {
  id: number;
  name: string;
  model: string;
  isDefault: boolean;
}

export interface AgentVisibility {
  mcp: number[];
  skill: string[];
  /** MCP server id → 显式工具名白名单；缺省/空表示该 server 全部工具可见。 */
  mcpTools?: Record<string, string[]>;
}

/** 可见工具(编辑器开关用;schema 原样回传 PUT /tools/{key})。 */
export interface AgentToolInfo {
  key: string;
  system: boolean;
  description: string;
  schema?: unknown;
  agents: string[];
  enabled: boolean;
  kind: string;
}

/** GET /api/agents/{key} 的 camelCase 视图。 */
export interface AgentEditorDetail {
  agent: AgentProfile;
  prompt: string;
  variables: PromptVar[];
  versions: PromptVersion[];
  llmProfiles: LlmProfileOption[];
  visibility: AgentVisibility;
  wrapupPrompt: string;
  wrapupDefault: string;
  wrapupMaxTurns: number;
  wrapupMaxTurnsDefault: number;
  taskTimeoutSupported: boolean;
  taskTimeoutPrompt: string;
  taskTimeoutDefault: string;
  taskTimeoutMaxTurns: number;
  taskTimeoutMaxTurnsDefault: number;
}

/** 高级配置草稿(数值用字符串承载输入框中间态;llmProfileId=""=跟随)。 */
export interface AgentConfigDraft {
  maxTurns: string;
  runSeconds: string;
  webSearch: boolean;
  interactiveShell: boolean;
  llmProfileId: string;
}

/** 触发后处理策略局部更新(PUT /config;只带上传字段)。 */
export interface TriggerBehaviorPatch {
  triggerRunMode?: "serial" | "parallel";
  triggerMergeMode?: "by_task" | "all" | "none";
  triggerMaxParallel?: number;
}

/** 触发器新建/编辑草稿(camelCase;提交前经 triggerBody 转 snake_case)。 */
export interface TriggerDraft {
  enabled: boolean;
  intervalSec: number;
  onFinding: boolean;
  onGoalMet: boolean;
  onTaskTimeout: boolean;
  onToolCall: boolean;
  onTaskCreate: boolean;
  intervalMessage: string;
  findingMessage: string;
  goalMessage: string;
  taskTimeoutMessage: string;
  toolCallMessage: string;
  taskCreateMessage: string;
  toolNames: string[];
}

export interface PreviewResult {
  rendered: string;
  error?: string;
}

export function emptyTriggerDraft(): TriggerDraft {
  return {
    enabled: true,
    intervalSec: 0,
    onFinding: false,
    onGoalMet: false,
    onTaskTimeout: false,
    onToolCall: false,
    onTaskCreate: false,
    intervalMessage: "",
    findingMessage: "",
    goalMessage: "",
    taskTimeoutMessage: "",
    toolCallMessage: "",
    taskCreateMessage: "",
    toolNames: [],
  };
}

/** 已有触发器 → 表单草稿回填。 */
export function draftFromTrigger(t: AgentTrigger): TriggerDraft {
  return {
    enabled: t.enabled,
    intervalSec: t.intervalSec,
    onFinding: t.onFinding,
    onGoalMet: t.onGoalMet,
    onTaskTimeout: t.onTaskTimeout,
    onToolCall: t.onToolCall,
    onTaskCreate: t.onTaskCreate,
    intervalMessage: t.intervalMessage,
    findingMessage: t.findingMessage,
    goalMessage: t.goalMessage,
    taskTimeoutMessage: t.taskTimeoutMessage,
    toolCallMessage: t.toolCallMessage,
    taskCreateMessage: t.taskCreateMessage,
    toolNames: [...(t.toolNames ?? [])],
  };
}

/** 草稿 → server triggerReq(与 server/triggers.go validateTrigger 同规则)。 */
export function triggerBody(d: TriggerDraft): Record<string, unknown> {
  return {
    enabled: d.enabled,
    interval_sec: Math.max(0, Math.floor(d.intervalSec || 0)),
    on_finding: d.onFinding,
    on_goal_met: d.onGoalMet,
    on_task_timeout: d.onTaskTimeout,
    on_tool_call: d.onToolCall,
    on_task_create: d.onTaskCreate,
    interval_message: d.intervalMessage.trim(),
    finding_message: d.findingMessage.trim(),
    goal_message: d.goalMessage.trim(),
    task_timeout_message: d.taskTimeoutMessage.trim(),
    tool_call_message: d.toolCallMessage.trim(),
    task_create_message: d.taskCreateMessage.trim(),
    tool_names: d.onToolCall ? d.toolNames : [],
  };
}

/** 客户端预校验(镜像 server validateTrigger);返回 "" 表示通过。 */
export function validateTriggerDraft(d: TriggerDraft): string {
  const hasCondition =
    d.intervalSec > 0 || d.onFinding || d.onGoalMet || d.onTaskTimeout || d.onToolCall || d.onTaskCreate;
  if (!hasCondition) {
    return "至少选择一种触发条件(定时/发现 finding/目标达成/任务超时/工具调用/任务创建)";
  }
  if (d.onToolCall && d.toolNames.length === 0) {
    return "工具调用触发至少选择一个工具";
  }
  return "";
}

/**
 * 配置草稿 → PUT /agents/{key}/config body。
 * 上游语义:llm_profile_id 恒提交(""→null=显式解绑);轮次/墙钟仅非 mainagent/goals 提交;
 * web_search/interactive_shell 仅非 goals 提交 — 避免把隐藏字段覆盖成默认。
 */
export function configBody(draft: AgentConfigDraft, agentKey: string): Record<string, unknown> {
  const body: Record<string, unknown> = {
    llm_profile_id: draft.llmProfileId === "" ? null : Number(draft.llmProfileId),
  };
  const showBudget = agentKey !== "mainagent" && agentKey !== "goals";
  if (showBudget) {
    body.max_turns = Math.max(0, Math.floor(Number(draft.maxTurns) || 0));
    body.run_seconds = Math.max(0, Math.floor(Number(draft.runSeconds) || 0));
  }
  if (agentKey !== "goals") {
    body.web_search = draft.webSearch;
    body.interactive_shell = draft.interactiveShell;
  }
  return body;
}

/** 客户端检索:key/名称/描述/角色 子串命中(大小写不敏感)。 */
export function filterAgents(items: AgentProfile[], query: string): AgentProfile[] {
  const q = query.trim().toLowerCase();
  if (!q) return items;
  return items.filter((a) =>
    [a.key, a.name, a.description ?? "", a.role].join(" ").toLowerCase().includes(q),
  );
}

// ---- 原始 payload(snake_case)----

export interface RawAgent {
  id?: string | number;
  key?: string;
  name?: string;
  description?: string;
  role?: string;
  builtin?: boolean;
  enabled?: boolean;
  llm_profile_id?: number | null;
  max_turns?: number;
  run_seconds?: number;
  web_search?: boolean;
  interactive_shell?: boolean;
  trigger_run_mode?: string;
  trigger_merge_mode?: string;
  trigger_max_parallel?: number;
  mcp_count?: number;
  skill_count?: number;
  tool_count?: number;
}

export interface RawDetail {
  agent?: RawAgent;
  prompt?: string;
  variables?: { name?: string; description?: string; example?: string; source?: string }[];
  versions?: { version?: number; template_text?: string; note?: string; ts?: string }[];
  visibility?: { mcp?: number[]; skill?: string[]; mcp_tools?: Record<string, string[]> };
  llm_profiles?: { id?: number; name?: string; model?: string; is_default?: boolean }[];
  wrapup_prompt?: string;
  wrapup_default?: string;
  wrapup_max_turns?: number;
  wrapup_max_turns_default?: number;
  task_timeout_wrapup_supported?: boolean;
  task_timeout_wrapup_prompt?: string;
  task_timeout_wrapup_default?: string;
  task_timeout_wrapup_max_turns?: number;
  task_timeout_wrapup_max_turns_default?: number;
}

export interface RawTrigger {
  id?: number;
  agent_key?: string;
  enabled?: boolean;
  interval_sec?: number;
  on_finding?: boolean;
  on_goal_met?: boolean;
  on_task_timeout?: boolean;
  on_tool_call?: boolean;
  on_task_create?: boolean;
  interval_message?: string;
  finding_message?: string;
  goal_message?: string;
  task_timeout_message?: string;
  tool_call_message?: string;
  task_create_message?: string;
  tool_names?: string[];
  last_fire?: string;
}

export interface RawTool {
  key?: string;
  system?: boolean;
  description?: string;
  schema?: unknown;
  agents?: string[];
  enabled?: boolean;
  kind?: string;
}

export interface RawSkill {
  name?: string;
  description?: string;
  license?: string;
  compatibility?: string;
  mcps?: string[];
  files?: string[];
  calls?: number;
  tasks?: number;
  usage_agents?: string[];
  last_used?: string;
}

// ---- 映射(DTO → camelCase 视图)----

export function mapAgent(a: RawAgent): AgentProfile {
  return {
    id: String(a.id ?? ""),
    key: a.key ?? "",
    name: a.name ?? "",
    description: a.description,
    role: a.role ?? "",
    builtin: !!a.builtin,
    enabled: !!a.enabled,
    llmProfileId: a.llm_profile_id ?? null,
    maxTurns: a.max_turns ?? 0,
    runSeconds: a.run_seconds ?? 600,
    webSearch: !!a.web_search,
    interactiveShell: !!a.interactive_shell,
    triggerRunMode: a.trigger_run_mode === "parallel" ? "parallel" : "serial",
    triggerMergeMode:
      a.trigger_merge_mode === "by_task" || a.trigger_merge_mode === "none" ? a.trigger_merge_mode : "all",
    triggerMaxParallel: a.trigger_max_parallel ?? 5,
    mcpCount: a.mcp_count,
    skillCount: a.skill_count,
    toolCount: a.tool_count,
  };
}

export function mapDetail(p: RawDetail): AgentEditorDetail {
  return {
    agent: mapAgent(p.agent ?? {}),
    prompt: p.prompt ?? "",
    variables: (p.variables ?? []).map((v) => ({
      name: v.name ?? "",
      description: v.description ?? "",
      example: v.example ?? "",
      source: v.source ?? "",
    })),
    versions: (p.versions ?? []).map((v) => ({
      version: v.version ?? 0,
      template: v.template_text ?? "",
      note: v.note ?? "",
      createdAt: v.ts ?? "",
    })),
    llmProfiles: (p.llm_profiles ?? []).map((x) => ({
      id: Number(x.id ?? 0),
      name: x.name ?? "",
      model: x.model ?? "",
      isDefault: !!x.is_default,
    })),
    visibility: {
      mcp: p.visibility?.mcp ?? [],
      skill: p.visibility?.skill ?? [],
      mcpTools: p.visibility?.mcp_tools ?? {},
    },
    wrapupPrompt: p.wrapup_prompt ?? "",
    wrapupDefault: p.wrapup_default ?? "",
    wrapupMaxTurns: p.wrapup_max_turns ?? 0,
    wrapupMaxTurnsDefault: p.wrapup_max_turns_default ?? 5,
    taskTimeoutSupported: !!p.task_timeout_wrapup_supported,
    taskTimeoutPrompt: p.task_timeout_wrapup_prompt ?? "",
    taskTimeoutDefault: p.task_timeout_wrapup_default ?? "",
    taskTimeoutMaxTurns: p.task_timeout_wrapup_max_turns ?? 0,
    taskTimeoutMaxTurnsDefault: p.task_timeout_wrapup_max_turns_default ?? 5,
  };
}

export function mapTrigger(t: RawTrigger): AgentTrigger {
  return {
    id: t.id ?? 0,
    agentKey: t.agent_key ?? "",
    enabled: !!t.enabled,
    intervalSec: t.interval_sec ?? 0,
    onFinding: !!t.on_finding,
    onGoalMet: !!t.on_goal_met,
    onTaskTimeout: !!t.on_task_timeout,
    onToolCall: !!t.on_tool_call,
    onTaskCreate: !!t.on_task_create,
    intervalMessage: t.interval_message ?? "",
    findingMessage: t.finding_message ?? "",
    goalMessage: t.goal_message ?? "",
    taskTimeoutMessage: t.task_timeout_message ?? "",
    toolCallMessage: t.tool_call_message ?? "",
    taskCreateMessage: t.task_create_message ?? "",
    toolNames: t.tool_names ?? [],
    lastFire: t.last_fire,
  };
}

export function mapSkill(s: RawSkill): SkillMeta {
  return {
    name: s.name ?? "",
    description: s.description,
    license: s.license,
    compatibility: s.compatibility,
    mcps: s.mcps ?? [],
    files: s.files ?? [],
    calls: s.calls ?? 0,
    tasks: s.tasks ?? 0,
    usageAgents: s.usage_agents ?? [],
    lastUsed: s.last_used,
  };
}

export function mapTool(t: RawTool): AgentToolInfo {
  return {
    key: t.key ?? "",
    system: !!t.system,
    description: t.description ?? "",
    schema: t.schema,
    agents: t.agents ?? [],
    enabled: !!t.enabled,
    kind: t.kind ?? "builtin",
  };
}

export function errorMessage(e: unknown, fallback: string): string {
  return e instanceof ApiError ? e.message : fallback;
}
