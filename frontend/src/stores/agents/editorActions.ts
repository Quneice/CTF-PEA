// stores/agents/editorActions.ts — 编辑器域 action 工厂(从 useAgentsStore 拆出)。
// 覆盖:openEditor(详情+分区草稿预填+侧列表 best-effort+门控)/closeEditor/页签切换/
// prompt 保存·恢复默认·预览/收尾词(per-run 与 task-timeout 分端点)/高级配置。
// 预览接编辑器 epoch 守卫:切到别的 agent 后,慢的旧预览响应不落地。
import { api } from "../../lib/api";
import type { AgentTrigger, McpServer, SkillMeta } from "../../lib/types";
import type { AgentsState } from "../useAgentsStore";
import {
  configBody,
  errorMessage,
  mapDetail,
  mapSkill,
  mapTool,
  type AgentConfigDraft,
  type AgentEditorDetail,
  type AgentToolInfo,
  type PreviewResult,
  type RawDetail,
  type RawSkill,
  type RawTool,
} from "./agentsDomain";
import type { DetailGuard } from "./agentsGuard";

export type SliceSet = (partial: Partial<AgentsState> | ((s: AgentsState) => Partial<AgentsState>)) => void;
export type SliceGet = () => AgentsState;

const EMPTY_CONFIG_DRAFT: AgentConfigDraft = {
  maxTurns: "0",
  runSeconds: "600",
  webSearch: false,
  interactiveShell: false,
  llmProfileId: "",
};

export function emptyConfigDraft(): AgentConfigDraft {
  return { ...EMPTY_CONFIG_DRAFT };
}

/** 编辑器域状态字段(含触发器与侧列表;AgentsState extends 它)。 */
export interface EditorFields {
  editorKey: string | null;
  detail: AgentEditorDetail | null;
  editorLoading: boolean;
  editorError: string | null;
  /** 当前编辑器页签(prompt|wrapup|triggers|visibility|config) */
  activeTab: string;
  /** 正在保存的分区标识(prompt|promptReset|wrapup|taskTimeout|config) */
  sectionBusy: string | null;
  promptDraft: string;
  preview: PreviewResult | null;
  previewing: boolean;
  wrapupDraft: string;
  wrapupTurnsDraft: string;
  taskTimeoutDraft: string;
  taskTimeoutTurnsDraft: string;
  configDraft: AgentConfigDraft;
  mcpServers: McpServer[];
  skills: SkillMeta[];
  tools: AgentToolInfo[];
  trafficCaptureOn: boolean;
  webSearchGlobalOn: boolean;
  triggers: AgentTrigger[];
  triggersLoading: boolean;
  triggerSaving: boolean;
  triggerError: string | null;
}

/** 由详情回填各分区草稿(打开编辑器/保存成功重拉后调用)。 */
function seedDrafts(set: SliceSet, detail: AgentEditorDetail) {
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

/** 编辑器域 action 集合(组合进 AgentsState)。 */
export type EditorActionsSlice = Pick<
  AgentsState,
  | "openEditor"
  | "closeEditor"
  | "setActiveTab"
  | "setPromptDraft"
  | "savePrompt"
  | "resetPrompt"
  | "previewPrompt"
  | "clearPreview"
  | "setWrapupDraft"
  | "saveWrapup"
  | "resetWrapup"
  | "setTaskTimeoutDraft"
  | "saveTaskTimeoutWrapup"
  | "resetTaskTimeoutWrapup"
  | "setConfigDraft"
  | "saveConfig"
>;

export function createEditorActions(guard: DetailGuard, set: SliceSet, get: SliceGet): EditorActionsSlice {
  /** 仅重拉 agent 详情(保存/恢复默认后刷新版本与默认值),侧列表保持不动。 */
  async function refetchDetail(key: string): Promise<void> {
    const request = guard.next();
    try {
      const p = await api<RawDetail>(`/api/agents/${key}`);
      if (request !== guard.current() || get().editorKey !== key) return;
      const detail = mapDetail(p);
      set({ detail, editorError: null });
      seedDrafts(set, detail);
    } catch (e) {
      if (request !== guard.current()) return;
      set({ editorError: errorMessage(e, "详情刷新失败") });
    }
  }

  return {
    openEditor: async (key) => {
      const request = guard.next();
      set({
        editorKey: key,
        editorLoading: true,
        editorError: null,
        detail: null,
        activeTab: "prompt",
        preview: null,
        previewing: false, // 挂起中的旧预览态一并清掉(A 的预览不再弹到 B)
        triggers: [],
        triggersLoading: false,
        triggerError: null,
        sectionBusy: null,
      });
      // 侧列表 + 门控:best-effort,失败回落空值(不阻塞编辑器);落地前比对 epoch
      void api<{ servers?: McpServer[] }>("/api/mcp")
        .then((r) => {
          if (request === guard.current()) set({ mcpServers: r.servers ?? [] });
        })
        .catch(() => {});
      void api<{ skills?: RawSkill[] }>("/api/skills")
        .then((r) => {
          if (request === guard.current()) set({ skills: (r.skills ?? []).map(mapSkill) });
        })
        .catch(() => {});
      void api<{ tools?: RawTool[] }>("/api/tools")
        .then((r) => {
          if (request === guard.current()) set({ tools: (r.tools ?? []).map(mapTool) });
        })
        .catch(() => {});
      void api<{ traffic_capture?: boolean; web_search_enabled?: boolean }>("/api/settings")
        .then((r) => {
          if (request === guard.current())
            set({ trafficCaptureOn: !!r.traffic_capture, webSearchGlobalOn: !!r.web_search_enabled });
        })
        .catch(() => {});
      try {
        const p = await api<RawDetail>(`/api/agents/${key}`);
        if (request !== guard.current()) return;
        const detail = mapDetail(p);
        set({ detail, editorLoading: false });
        seedDrafts(set, detail);
        if (!detail.agent.builtin) await get().loadTriggers();
      } catch (e) {
        if (request !== guard.current()) return;
        set({ editorLoading: false, editorError: errorMessage(e, "详情加载失败") });
      }
    },

    closeEditor: () => {
      guard.invalidate(); // 作废在途详情/侧列表/预览/触发器响应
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
        configDraft: emptyConfigDraft(),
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
      const request = guard.current(); // 过期响应守卫:切 agent 后旧预览不落地
      set({ previewing: true, preview: null, error: null });
      try {
        // 服务端恒 200,渲染失败以 error 字段回传(body.error 上屏)
        const r = await api<PreviewResult>(`/api/agents/${key}/prompt/preview`, {
          method: "POST",
          body: JSON.stringify({ template: get().promptDraft, ...(sample ? { sample } : {}) }),
        });
        if (request !== guard.current() || get().editorKey !== key) return;
        set({ preview: { rendered: r.rendered ?? "", error: r.error }, previewing: false });
      } catch (e) {
        if (request !== guard.current()) return;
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
  };
}

/** 组合 store 时复用的初始编辑器字段(useAgentsStore 初始化与 reset 用)。 */
export function emptyEditorFields(): EditorFields {
  return {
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
    configDraft: emptyConfigDraft(),
    mcpServers: [],
    skills: [],
    tools: [],
    trafficCaptureOn: true,
    webSearchGlobalOn: false,
    triggers: [],
    triggersLoading: false,
    triggerSaving: false,
    triggerError: null,
  };
}
