// stores/agents/listActions.ts — 列表域 action 工厂(从 useAgentsStore 拆出):
// 列表加载(GET /api/agents,附三类绑定计数)/检索/创建(POST)/删除(DELETE,内置由 server 400)。
import { api } from "../../lib/api";
import type { AgentsState } from "../useAgentsStore";
import { AGENT_KEY_RE, errorMessage, mapAgent, type RawAgent } from "./agentsDomain";
import type { SliceGet, SliceSet } from "./editorActions";

/** 列表域 action 集合(组合进 AgentsState)。 */
export type ListActionsSlice = Pick<AgentsState, "load" | "setQuery" | "create" | "remove">;

export function createListActions(set: SliceSet, get: SliceGet): ListActionsSlice {
  return {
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
  };
}
