// stores/useAgentsStore.ts — Agent 管理与编辑器(列表/详情/各分区保存/预览/触发器/可见性/配置)。
// server 契约已逐一 grep 核实(server/server.go 路由 + server/server_mgmt.go + server/triggers.go):
// - GET    /api/agents → {agents:[AgentDTO]}(snake_case;列表附 mcp_count/skill_count/tool_count)
// - POST   /api/agents body {key,name,description};DELETE /api/agents/{key}(内置拒绝)
// - GET    /api/agents/{key} → {agent,prompt,variables,versions,visibility,llm_profiles,
//          wrapup_prompt,wrapup_default,wrapup_max_turns,wrapup_max_turns_default,
//          task_timeout_wrapup_supported,task_timeout_wrapup_prompt,task_timeout_wrapup_default,
//          task_timeout_wrapup_max_turns,task_timeout_wrapup_max_turns_default}
// - PUT    /api/agents/{key}/prompt body {template,note};POST …/prompt/reset
// - POST   …/prompt/preview body {template,sample} → {rendered,error?}(恒 200,错误在 body)
// - PUT    …/wrapup body {prompt,max_turns};POST …/wrapup/reset
//   PUT    …/wrapup/task-timeout;POST …/wrapup/task-timeout/reset(与 per-run 分端点)
// - PUT    …/config(全字段可选;llm_profile_id 三态:缺省不动/null 解绑/数字绑定)
// - GET/PUT …/visibility body {mcp:number[],skill:string[]}
// - GET/POST …/triggers;PATCH/DELETE /api/triggers/{id}(无 agent key 前缀)
// - PUT    /api/tools/{key} body {description,schema,agents,enabled}(可见工具绑定翻转)
// 侧列表(编辑器用):GET /api/mcp、/api/skills、/api/tools、/api/settings(流量捕获/联网搜索门控)。
// 触发器仅自定义 agent(server/triggers.go:仅 CUSTOM);mainagent/goals 不展示轮次等字段(上游语义)。
import { create } from "zustand";
import { ApiError, api } from "../lib/api";
import type { AgentProfile, AgentTrigger, McpServer, SkillMeta } from "../lib/types";

/** 流量工具受全局流量捕获开关门控(绑定可选,捕获关闭时不可用)。 */
export const TRAFFIC_TOOL_KEYS = new Set(["traffic_search", "traffic_get"]);

/** agent key 规则(镜像 server reAgentKey:小写字母开头,仅小写字母/数字/下划线)。 */
export const AGENT_KEY_RE = /^[a-z][a-z0-9_]*$/;

// ---- 类型 ----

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

interface RawAgent {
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

interface RawDetail {
  agent?: RawAgent;
  prompt?: string;
  variables?: { name?: string; description?: string; example?: string; source?: string }[];
  versions?: { version?: number; template_text?: string; note?: string; ts?: string }[];
  visibility?: { mcp?: number[]; skill?: string[] };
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

interface RawTrigger {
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

interface RawTool {
  key?: string;
  system?: boolean;
  description?: string;
  schema?: unknown;
  agents?: string[];
  enabled?: boolean;
  kind?: string;
}

interface RawSkill {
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

function mapAgent(a: RawAgent): AgentProfile {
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

function mapDetail(p: RawDetail): AgentEditorDetail {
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
    visibility: { mcp: p.visibility?.mcp ?? [], skill: p.visibility?.skill ?? [] },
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

function mapTrigger(t: RawTrigger): AgentTrigger {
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

function errorMessage(e: unknown, fallback: string): string {
  return e instanceof ApiError ? e.message : fallback;
}

// ---- store ----

export interface PreviewResult {
  rendered: string;
  error?: string;
}

interface AgentsState {
  // 列表
  items: AgentProfile[];
  loading: boolean;
  error: string | null;
  query: string;
  /** 新建 agent 在途 */
  saving: boolean;
  /** 删除在途的 key */
  removingKey: string | null;
  // 编辑器
  editorKey: string | null;
  detail: AgentEditorDetail | null;
  editorLoading: boolean;
  editorError: string | null;
  /** 当前编辑器页签(prompt|wrapup|triggers|visibility|config) */
  activeTab: string;
  /** 正在保存的分区标识(prompt|promptReset|wrapup|taskTimeout|config) */
  sectionBusy: string | null;
  // 分区草稿(跨页签保持)
  promptDraft: string;
  preview: PreviewResult | null;
  previewing: boolean;
  wrapupDraft: string;
  wrapupTurnsDraft: string;
  taskTimeoutDraft: string;
  taskTimeoutTurnsDraft: string;
  configDraft: AgentConfigDraft;
  // 编辑器侧列表与门控
  mcpServers: McpServer[];
  skills: SkillMeta[];
  tools: AgentToolInfo[];
  trafficCaptureOn: boolean;
  webSearchGlobalOn: boolean;
  // 触发器
  triggers: AgentTrigger[];
  triggersLoading: boolean;
  triggerSaving: boolean;
  triggerError: string | null;

  load: () => Promise<void>;
  setQuery: (q: string) => void;
  /** 创建自定义 agent;成功返回新 key,失败返回 null(非法 key 客户端直接拒绝) */
  create: (key: string, name: string, description: string) => Promise<string | null>;
  remove: (key: string) => Promise<boolean>;
  /** 打开编辑器:详情 + 分区草稿预填 + 侧列表(best-effort)+ 触发器(仅自定义) */
  openEditor: (key: string) => Promise<void>;
  closeEditor: () => void;
  setActiveTab: (tab: string) => void;
  setPromptDraft: (text: string) => void;
  savePrompt: (note?: string) => Promise<boolean>;
  resetPrompt: () => Promise<boolean>;
  /** 变量注入预览(POST prompt/preview;sample 覆盖变量示例值) */
  previewPrompt: (sample?: Record<string, string>) => Promise<void>;
  clearPreview: () => void;
  setWrapupDraft: (text: string, turns?: string) => void;
  saveWrapup: () => Promise<boolean>;
  resetWrapup: () => Promise<boolean>;
  setTaskTimeoutDraft: (text: string, turns?: string) => void;
  saveTaskTimeoutWrapup: () => Promise<boolean>;
  resetTaskTimeoutWrapup: () => Promise<boolean>;
  setConfigDraft: (patch: Partial<AgentConfigDraft>) => void;
  saveConfig: () => Promise<boolean>;
  /** MCP/Skill 可见性整体提交(乐观更新,失败回滚) */
  setVisibility: (mcp: number[], skill: string[]) => Promise<boolean>;
  /** 翻转 agent 在某工具 agents 数组中的绑定(PUT /tools/{key};乐观更新,失败回滚) */
  toggleToolBinding: (tool: AgentToolInfo) => Promise<boolean>;
  loadTriggers: () => Promise<void>;
  createTrigger: (draft: TriggerDraft) => Promise<boolean>;
  updateTrigger: (id: number, draft: TriggerDraft) => Promise<boolean>;
  deleteTrigger: (id: number) => Promise<boolean>;
  /** 行内启停:保留其余字段,仅翻转 enabled */
  toggleTrigger: (t: AgentTrigger) => Promise<boolean>;
  /** 触发后处理策略(触发器页;PUT /config 只带触发字段,server 以存量值回填其余) */
  saveTriggerBehavior: (patch: TriggerBehaviorPatch) => Promise<boolean>;
  /** 清空本地状态并作废在途响应(过期响应守卫) */
  reset: () => void;
}

const EMPTY_CONFIG_DRAFT: AgentConfigDraft = {
  maxTurns: "0",
  runSeconds: "600",
  webSearch: false,
  interactiveShell: false,
  llmProfileId: "",
};

export const useAgentsStore = create<AgentsState>()((set, get) => {
  // 过期响应守卫:连续打开不同 agent 时,慢的旧详情响应直接丢弃
  let detailSeq = 0;

  /** 由详情回填各分区草稿(打开编辑器/保存成功重拉后调用)。 */
  function seedDrafts(detail: AgentEditorDetail) {
    set({
      promptDraft: detail.prompt,
      wrapupDraft: detail.wrapupPrompt,
      wrapupTurnsDraft: String(detail.wrapupMaxTurns ?? 0),
      taskTimeoutDraft: detail.taskTimeoutPrompt,
      taskTimeoutTurnsDraft: String(detail.taskTimeoutMaxTurns ?? 0),
      configDraft: {
        maxTurns: String(detail.agent.maxTurns ?? 0),
        runSeconds: String(detail.agent.runSeconds ?? 600),
        webSearch: !!detail.agent.webSearch,
        interactiveShell: !!detail.agent.interactiveShell,
        llmProfileId: detail.agent.llmProfileId != null ? String(detail.agent.llmProfileId) : "",
      },
    });
  }

  /** 仅重拉 agent 详情(保存/恢复默认后刷新版本与默认值),侧列表保持不动。 */
  async function refetchDetail(key: string): Promise<void> {
    const request = ++detailSeq;
    try {
      const p = await api<RawDetail>(`/api/agents/${key}`);
      if (request !== detailSeq || get().editorKey !== key) return;
      const detail = mapDetail(p);
      set({ detail, editorError: null });
      seedDrafts(detail);
    } catch (e) {
      if (request !== detailSeq) return;
      set({ editorError: errorMessage(e, "详情刷新失败") });
    }
  }

  return {
    items: [],
    loading: false,
    error: null,
    query: "",
    saving: false,
    removingKey: null,
    editorKey: null,
    detail: null,
    editorLoading: false,
    editorError: null,
    activeTab: "prompt",
    sectionBusy: null,
    promptDraft: "",
    preview: null,
    previewing: false,
    wrapupDraft: "",
    wrapupTurnsDraft: "0",
    taskTimeoutDraft: "",
    taskTimeoutTurnsDraft: "0",
    configDraft: EMPTY_CONFIG_DRAFT,
    mcpServers: [],
    skills: [],
    tools: [],
    trafficCaptureOn: true,
    webSearchGlobalOn: false,
    triggers: [],
    triggersLoading: false,
    triggerSaving: false,
    triggerError: null,

    load: async () => {
      set({ loading: true, error: null });
      try {
        const r = await api<{ agents?: RawAgent[] }>("/api/agents");
        set({ items: (r.agents ?? []).map(mapAgent), loading: false });
      } catch (e) {
        set({ loading: false, error: errorMessage(e, "加载失败") });
      }
    },

    setQuery: (q) => set({ query: q }),

    create: async (key, name, description) => {
      const trimmedKey = key.trim();
      if (!AGENT_KEY_RE.test(trimmedKey)) {
        set({ error: "key 需小写字母开头，仅含小写字母/数字/下划线" });
        return null;
      }
      if (!name.trim()) {
        set({ error: "名称不能为空" });
        return null;
      }
      set({ saving: true, error: null });
      try {
        const a = await api<RawAgent>("/api/agents", {
          method: "POST",
          body: JSON.stringify({ key: trimmedKey, name: name.trim(), description: description.trim() }),
        });
        set({ saving: false });
        await get().load();
        await get().openEditor(String(a.key ?? trimmedKey));
        return String(a.key ?? trimmedKey);
      } catch (e) {
        set({ saving: false, error: errorMessage(e, "创建失败") });
        return null;
      }
    },

    remove: async (key) => {
      set({ removingKey: key, error: null });
      try {
        await api(`/api/agents/${key}`, { method: "DELETE" });
        set({ removingKey: null });
        if (get().editorKey === key) get().closeEditor();
        await get().load();
        return true;
      } catch (e) {
        set({ removingKey: null, error: errorMessage(e, "删除失败") });
        return false;
      }
    },

    openEditor: async (key) => {
      const request = ++detailSeq;
      set({
        editorKey: key,
        editorLoading: true,
        editorError: null,
        detail: null,
        activeTab: "prompt",
        preview: null,
        triggers: [],
        triggersLoading: false,
        triggerError: null,
        sectionBusy: null,
      });
      // 侧列表 + 门控:best-effort,失败回落空值(不阻塞编辑器)
      void api<{ servers?: McpServer[] }>("/api/mcp")
        .then((r) => {
          if (request === detailSeq) set({ mcpServers: r.servers ?? [] });
        })
        .catch(() => {});
      void api<{ skills?: RawSkill[] }>("/api/skills")
        .then((r) => {
          if (request === detailSeq)
            set({
              skills: (r.skills ?? []).map((s) => ({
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
              })),
            });
        })
        .catch(() => {});
      void api<{ tools?: RawTool[] }>("/api/tools")
        .then((r) => {
          if (request === detailSeq)
            set({
              tools: (r.tools ?? []).map((t) => ({
                key: t.key ?? "",
                system: !!t.system,
                description: t.description ?? "",
                schema: t.schema,
                agents: t.agents ?? [],
                enabled: !!t.enabled,
                kind: t.kind ?? "builtin",
              })),
            });
        })
        .catch(() => {});
      void api<{ traffic_capture?: boolean; web_search_enabled?: boolean }>("/api/settings")
        .then((r) => {
          if (request === detailSeq)
            set({ trafficCaptureOn: !!r.traffic_capture, webSearchGlobalOn: !!r.web_search_enabled });
        })
        .catch(() => {});
      try {
        const p = await api<RawDetail>(`/api/agents/${key}`);
        if (request !== detailSeq) return;
        const detail = mapDetail(p);
        set({ detail, editorLoading: false });
        seedDrafts(detail);
        if (!detail.agent.builtin) await get().loadTriggers();
      } catch (e) {
        if (request !== detailSeq) return;
        set({ editorLoading: false, editorError: errorMessage(e, "详情加载失败") });
      }
    },

    closeEditor: () => {
      detailSeq++; // 作废在途详情/侧列表响应
      set({
        editorKey: null,
        detail: null,
        editorLoading: false,
        editorError: null,
        activeTab: "prompt",
        sectionBusy: null,
        promptDraft: "",
        preview: null,
        previewing: false,
        wrapupDraft: "",
        wrapupTurnsDraft: "0",
        taskTimeoutDraft: "",
        taskTimeoutTurnsDraft: "0",
        configDraft: EMPTY_CONFIG_DRAFT,
        triggers: [],
        triggersLoading: false,
        triggerError: null,
      });
    },

    setActiveTab: (tab) => set({ activeTab: tab }),

    setPromptDraft: (text) => set({ promptDraft: text }),

    savePrompt: async (note = "") => {
      const key = get().editorKey;
      if (!key) return false;
      set({ sectionBusy: "prompt", error: null });
      try {
        await api<{ version: number }>(`/api/agents/${key}/prompt`, {
          method: "PUT",
          body: JSON.stringify({ template: get().promptDraft, note }),
        });
        set({ sectionBusy: null });
        await refetchDetail(key);
        return true;
      } catch (e) {
        set({ sectionBusy: null, error: errorMessage(e, "保存失败") });
        return false;
      }
    },

    resetPrompt: async () => {
      const key = get().editorKey;
      if (!key) return false;
      set({ sectionBusy: "promptReset", error: null });
      try {
        await api(`/api/agents/${key}/prompt/reset`, { method: "POST" });
        set({ sectionBusy: null });
        await refetchDetail(key);
        return true;
      } catch (e) {
        set({ sectionBusy: null, error: errorMessage(e, "恢复默认失败") });
        return false;
      }
    },

    previewPrompt: async (sample) => {
      const key = get().editorKey;
      if (!key) return;
      set({ previewing: true, preview: null, error: null });
      try {
        // 服务端恒 200,渲染失败以 error 字段回传(body.error 上屏)
        const r = await api<PreviewResult>(`/api/agents/${key}/prompt/preview`, {
          method: "POST",
          body: JSON.stringify({ template: get().promptDraft, ...(sample ? { sample } : {}) }),
        });
        set({ preview: { rendered: r.rendered ?? "", error: r.error }, previewing: false });
      } catch (e) {
        set({
          preview: { rendered: "", error: errorMessage(e, "预览失败") },
          previewing: false,
        });
      }
    },

    clearPreview: () => set({ preview: null }),

    setWrapupDraft: (text, turns) =>
      set((s) => ({
        wrapupDraft: text,
        wrapupTurnsDraft: turns ?? s.wrapupTurnsDraft,
      })),

    saveWrapup: async () => {
      const key = get().editorKey;
      if (!key) return false;
      set({ sectionBusy: "wrapup", error: null });
      try {
        const turns = Math.max(0, Math.floor(Number(get().wrapupTurnsDraft) || 0));
        await api(`/api/agents/${key}/wrapup`, {
          method: "PUT",
          body: JSON.stringify({ prompt: get().wrapupDraft, max_turns: turns }),
        });
        set({ sectionBusy: null });
        await refetchDetail(key);
        return true;
      } catch (e) {
        set({ sectionBusy: null, error: errorMessage(e, "收尾词保存失败") });
        return false;
      }
    },

    resetWrapup: async () => {
      const key = get().editorKey;
      if (!key) return false;
      set({ sectionBusy: "wrapup", error: null });
      try {
        await api(`/api/agents/${key}/wrapup/reset`, { method: "POST" });
        set({ sectionBusy: null });
        await refetchDetail(key);
        return true;
      } catch (e) {
        set({ sectionBusy: null, error: errorMessage(e, "恢复默认失败") });
        return false;
      }
    },

    setTaskTimeoutDraft: (text, turns) =>
      set((s) => ({
        taskTimeoutDraft: text,
        taskTimeoutTurnsDraft: turns ?? s.taskTimeoutTurnsDraft,
      })),

    saveTaskTimeoutWrapup: async () => {
      const key = get().editorKey;
      if (!key) return false;
      set({ sectionBusy: "taskTimeout", error: null });
      try {
        const turns = Math.max(0, Math.floor(Number(get().taskTimeoutTurnsDraft) || 0));
        await api(`/api/agents/${key}/wrapup/task-timeout`, {
          method: "PUT",
          body: JSON.stringify({ prompt: get().taskTimeoutDraft, max_turns: turns }),
        });
        set({ sectionBusy: null });
        await refetchDetail(key);
        return true;
      } catch (e) {
        set({ sectionBusy: null, error: errorMessage(e, "任务超时收尾词保存失败") });
        return false;
      }
    },

    resetTaskTimeoutWrapup: async () => {
      const key = get().editorKey;
      if (!key) return false;
      set({ sectionBusy: "taskTimeout", error: null });
      try {
        await api(`/api/agents/${key}/wrapup/task-timeout/reset`, { method: "POST" });
        set({ sectionBusy: null });
        await refetchDetail(key);
        return true;
      } catch (e) {
        set({ sectionBusy: null, error: errorMessage(e, "恢复默认失败") });
        return false;
      }
    },

    setConfigDraft: (patch) => set((s) => ({ configDraft: { ...s.configDraft, ...patch } })),

    saveConfig: async () => {
      const key = get().editorKey;
      if (!key) return false;
      set({ sectionBusy: "config", error: null });
      try {
        await api(`/api/agents/${key}/config`, {
          method: "PUT",
          body: JSON.stringify(configBody(get().configDraft, key)),
        });
        set({ sectionBusy: null });
        await refetchDetail(key);
        return true;
      } catch (e) {
        set({ sectionBusy: null, error: errorMessage(e, "配置保存失败") });
        return false;
      }
    },

    setVisibility: async (mcp, skill) => {
      const key = get().editorKey;
      const detail = get().detail;
      if (!key || !detail) return false;
      const prev = detail.visibility;
      set({ detail: { ...detail, visibility: { mcp, skill } }, error: null });
      try {
        await api(`/api/agents/${key}/visibility`, {
          method: "PUT",
          body: JSON.stringify({ mcp, skill }),
        });
        return true;
      } catch (e) {
        // 失败回滚,UI 不谎报状态
        set({ detail: { ...get().detail!, visibility: prev }, error: errorMessage(e, "可见性保存失败") });
        return false;
      }
    },

    toggleToolBinding: async (tool) => {
      const key = get().editorKey;
      if (!key) return false;
      const on = tool.agents.includes(key);
      const nextAgents = on ? tool.agents.filter((k) => k !== key) : [...tool.agents, key];
      const prevTools = get().tools;
      set({
        tools: prevTools.map((t) => (t.key === tool.key ? { ...t, agents: nextAgents } : t)),
        error: null,
      });
      try {
        await api(`/api/tools/${tool.key}`, {
          method: "PUT",
          body: JSON.stringify({
            description: tool.description,
            schema: tool.schema,
            agents: nextAgents,
            enabled: tool.enabled,
          }),
        });
        return true;
      } catch (e) {
        set({ tools: prevTools, error: errorMessage(e, "工具绑定更新失败") });
        return false;
      }
    },

    loadTriggers: async () => {
      const key = get().editorKey;
      if (!key) return;
      set({ triggersLoading: true, triggerError: null });
      try {
        const r = await api<{ triggers?: RawTrigger[] }>(`/api/agents/${key}/triggers`);
        set({ triggers: (r.triggers ?? []).map(mapTrigger), triggersLoading: false });
      } catch (e) {
        set({ triggersLoading: false, triggerError: errorMessage(e, "触发器加载失败") });
      }
    },

    createTrigger: async (draft) => {
      const key = get().editorKey;
      if (!key) return false;
      const invalid = validateTriggerDraft(draft);
      if (invalid) {
        set({ triggerError: invalid });
        return false;
      }
      set({ triggerSaving: true, triggerError: null });
      try {
        const t = await api<RawTrigger>(`/api/agents/${key}/triggers`, {
          method: "POST",
          body: JSON.stringify(triggerBody(draft)),
        });
        set({ triggers: [...get().triggers, mapTrigger(t)], triggerSaving: false });
        return true;
      } catch (e) {
        set({ triggerSaving: false, triggerError: errorMessage(e, "触发器创建失败") });
        return false;
      }
    },

    updateTrigger: async (id, draft) => {
      const invalid = validateTriggerDraft(draft);
      if (invalid) {
        set({ triggerError: invalid });
        return false;
      }
      set({ triggerSaving: true, triggerError: null });
      try {
        // server 路由:PATCH /api/triggers/{id}(无 agent key 前缀)
        await api(`/api/triggers/${id}`, { method: "PATCH", body: JSON.stringify(triggerBody(draft)) });
        set({
          triggers: get().triggers.map((t) => (t.id === id ? { ...t, ...draft } : t)),
          triggerSaving: false,
        });
        return true;
      } catch (e) {
        set({ triggerSaving: false, triggerError: errorMessage(e, "触发器保存失败") });
        return false;
      }
    },

    deleteTrigger: async (id) => {
      set({ triggerError: null });
      try {
        await api(`/api/triggers/${id}`, { method: "DELETE" });
        set({ triggers: get().triggers.filter((t) => t.id !== id) });
        return true;
      } catch (e) {
        set({ triggerError: errorMessage(e, "触发器删除失败") });
        return false;
      }
    },

    toggleTrigger: async (t) => {
      const draft = { ...draftFromTrigger(t), enabled: !t.enabled };
      const ok = await get().updateTrigger(t.id, draft);
      return ok;
    },

    saveTriggerBehavior: async (patch) => {
      const key = get().editorKey;
      if (!key) return false;
      set({ triggerError: null });
      const body: Record<string, unknown> = {};
      if (patch.triggerRunMode != null) body.trigger_run_mode = patch.triggerRunMode;
      if (patch.triggerMergeMode != null) body.trigger_merge_mode = patch.triggerMergeMode;
      if (patch.triggerMaxParallel != null) body.trigger_max_parallel = patch.triggerMaxParallel;
      if (Object.keys(body).length === 0) return true;
      try {
        await api(`/api/agents/${key}/config`, { method: "PUT", body: JSON.stringify(body) });
        // server 响应仅 {ok};未传字段由 server 以存量值回填,本地只同步上传的字段
        set((s) =>
          s.detail
            ? {
                detail: {
                  ...s.detail,
                  agent: {
                    ...s.detail.agent,
                    ...(patch.triggerRunMode != null ? { triggerRunMode: patch.triggerRunMode } : {}),
                    ...(patch.triggerMergeMode != null ? { triggerMergeMode: patch.triggerMergeMode } : {}),
                    ...(patch.triggerMaxParallel != null ? { triggerMaxParallel: patch.triggerMaxParallel } : {}),
                  },
                },
              }
            : s,
        );
        return true;
      } catch (e) {
        set({ triggerError: errorMessage(e, "触发策略保存失败") });
        return false;
      }
    },

    reset: () => {
      detailSeq++; // 作废在途响应
      set({
        items: [],
        loading: false,
        error: null,
        query: "",
        saving: false,
        removingKey: null,
        editorKey: null,
        detail: null,
        editorLoading: false,
        editorError: null,
        activeTab: "prompt",
        sectionBusy: null,
        promptDraft: "",
        preview: null,
        previewing: false,
        wrapupDraft: "",
        wrapupTurnsDraft: "0",
        taskTimeoutDraft: "",
        taskTimeoutTurnsDraft: "0",
        configDraft: EMPTY_CONFIG_DRAFT,
        mcpServers: [],
        skills: [],
        tools: [],
        trafficCaptureOn: true,
        webSearchGlobalOn: false,
        triggers: [],
        triggersLoading: false,
        triggerSaving: false,
        triggerError: null,
      });
    },
  };
});
