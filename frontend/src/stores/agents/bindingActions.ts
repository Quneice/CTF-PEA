// stores/agents/bindingActions.ts — 可见性与触发器域 action 工具(从 useAgentsStore 拆出)。
// - MCP/Skill 可见性整体 PUT(乐观更新,失败回滚);
// - 可见工具绑定翻转(PUT /api/tools/{key} body {description,schema,agents,enabled};乐观回滚);
// - 触发器 CRUD:POST /api/agents/{key}/triggers、PATCH/DELETE /api/triggers/{id}(无 agent 前缀);
// - 触发后处理策略(PUT /config 只带触发字段,server 以存量值回填其余)。
// loadTriggers 接编辑器 epoch 守卫:切到别的 agent 后,慢的旧触发器响应不覆盖新列表。
import { api } from "../../lib/api";
import type { AgentsState } from "../useAgentsStore";
import {
  draftFromTrigger,
  errorMessage,
  mapTrigger,
  triggerBody,
  validateTriggerDraft,
  type RawTrigger,
  type TriggerBehaviorPatch,
  type TriggerDraft,
} from "./agentsDomain";
import type { DetailGuard } from "./agentsGuard";
import type { SliceGet, SliceSet } from "./editorActions";

/** 可见性/触发器域 action 集合(组合进 AgentsState)。 */
export type BindingActionsSlice = Pick<
  AgentsState,
  | "setVisibility"
  | "toggleToolBinding"
  | "loadTriggers"
  | "createTrigger"
  | "updateTrigger"
  | "deleteTrigger"
  | "toggleTrigger"
  | "saveTriggerBehavior"
>;

export function createBindingActions(guard: DetailGuard, set: SliceSet, get: SliceGet): BindingActionsSlice {
  return {
    setVisibility: async (mcp, skill, mcpTools) => {
      const key = get().editorKey;
      const detail = get().detail;
      if (!key || !detail) return false;
      const prev = detail.visibility;
      const next = { ...prev, mcp, skill, ...(mcpTools ? { mcpTools } : {}) };
      set({ detail: { ...detail, visibility: next }, error: null });
      try {
        await api(`/api/agents/${key}/visibility`, {
          method: "PUT",
          body: JSON.stringify({ mcp, skill, ...(mcpTools ? { mcp_tools: mcpTools } : {}) }),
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
      const request = guard.current(); // 过期响应守卫:切 agent 后旧列表不覆盖
      set({ triggersLoading: true, triggerError: null });
      try {
        const r = await api<{ triggers?: RawTrigger[] }>(`/api/agents/${key}/triggers`);
        if (request !== guard.current() || get().editorKey !== key) return;
        set({ triggers: (r.triggers ?? []).map(mapTrigger), triggersLoading: false });
      } catch (e) {
        if (request !== guard.current()) return;
        set({ triggersLoading: false, triggerError: errorMessage(e, "触发器加载失败") });
      }
    },

    createTrigger: async (draft: TriggerDraft) => {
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

    saveTriggerBehavior: async (patch: TriggerBehaviorPatch) => {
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
  };
}
