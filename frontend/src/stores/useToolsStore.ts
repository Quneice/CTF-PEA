// stores/useToolsStore.ts — 工具管理(内置工具开关/绑定/参数 schema 保存 + 自定义工具 CRUD/测试 + python 检测)。
// 纯函数与映射拆在同目录 tools/toolsDomain.ts(行映射/草稿校验/请求体/检索)。
// server 契约(逐一 grep 核实:server/server.go 路由注册 + server/server_mgmt.go + server/customtool.go):
// - GET  /api/tools → {tools:[{key,system,description,schema,agents,enabled,kind,exec,deferred,calls}]}
//   (calls 为服务端 best-effort 装配的运行时账本聚合)
// - PUT  /api/tools/{key} body {description,schema,agents,enabled}(key 由路径定,永不改)→ {ok}
// - POST /api/tools/{key}/reset → {ok}(恢复代码默认;非内置/不存在 404)
// - POST /api/tools/custom body {key,description,schema,agents,enabled,kind,exec,deferred} → {key}
//   kind ∈ command|script|http|shell;http 必须带 ≥1 property 的 schema;key 已存在 409
// - PUT  /api/tools/custom/{key} body 同上(无 key 字段)→ {ok}(只能改自定义,内置 400)
// - DELETE /api/tools/custom/{key} → {deleted}
// - POST /api/tools/custom/test body {kind,exec,params} → {output,is_error}(dry-run 未保存草稿;同一执行器)
// - POST /api/settings/python/detect → {python_interpreter}(未检测到 404;script 类工具的解释器)
// - 侧列表(best-effort):GET /api/agents(绑定勾选)、GET /api/settings(traffic_capture 门控流量工具)
import { create } from "zustand";
import { api } from "../lib/api";
import {
  errorMessage,
  mapAgentOption,
  mapTool,
  toolBodyFrom,
  validateCustomDraft,
  type AgentOption,
  type CustomToolDraft,
  type RawAgentOption,
  type RawTool,
  type ToolInfo,
  type ToolTestResult,
} from "./tools/toolsDomain";

interface ToolsState {
  // 列表域
  items: ToolInfo[];
  loading: boolean;
  error: string | null;
  /** agent 选项(绑定勾选;best-effort 侧列表) */
  agents: AgentOption[];
  /** 全局流量捕获开关(traffic_search/traffic_get 等流量工具的门控) */
  captureOn: boolean;

  // python 解释器(script 类自定义工具的执行前提)
  pythonDetecting: boolean;
  /** 最近一次检测到的解释器路径;"" = 未检测/未检测到 */
  pythonInterpreter: string;

  load: () => Promise<void>;
  /** 保存内置工具可编辑字段(描述/参数 schema/绑定/开关;PUT /tools/{key}) */
  updateTool: (
    key: string,
    patch: { description: string; schema: unknown; agents: string[]; enabled: boolean },
  ) => Promise<boolean>;
  /** 行内开关:保留其余字段仅翻转 enabled(乐观更新,失败回滚) */
  toggleToolEnabled: (tool: ToolInfo) => Promise<boolean>;
  /** 恢复代码默认(POST /tools/{key}/reset)→ 重拉列表 */
  resetTool: (key: string) => Promise<boolean>;
  /** 创建(key=null → POST,校验 key)或更新(PUT /tools/custom/{key})自定义工具 */
  saveCustomTool: (key: string | null, draft: CustomToolDraft) => Promise<boolean>;
  deleteCustomTool: (key: string) => Promise<boolean>;
  /** dry-run 当前(可能未保存)草稿:POST /tools/custom/test */
  testCustomTool: (
    kind: string,
    exec: Record<string, unknown>,
    params: Record<string, unknown>,
  ) => Promise<ToolTestResult>;
  /** 重跑解释器检测(POST /settings/python/detect);失败返回 "" 并落 error */
  detectPython: () => Promise<string>;
  /** 清空本地状态并作废在途响应 */
  reset: () => void;
}

export const useToolsStore = create<ToolsState>()((set, get) => {
  // 过期响应守卫:重拉序号,慢的旧列表响应一律丢弃
  let listSeq = 0;

  return {
    items: [],
    loading: false,
    error: null,
    agents: [],
    captureOn: false,
    pythonDetecting: false,
    pythonInterpreter: "",

    load: async () => {
      const request = ++listSeq;
      set({ loading: true, error: null });
      // 侧列表 best-effort:agents(绑定勾选)与全局流量捕获(工具门控)
      void api<{ agents?: RawAgentOption[] }>("/api/agents")
        .then((r) => {
          if (request === listSeq) set({ agents: (r.agents ?? []).map(mapAgentOption) });
        })
        .catch(() => {});
      void api<{ traffic_capture?: boolean }>("/api/settings")
        .then((r) => {
          if (request === listSeq) set({ captureOn: !!r.traffic_capture });
        })
        .catch(() => {});
      try {
        const r = await api<{ tools?: RawTool[] }>("/api/tools");
        if (request !== listSeq) return;
        set({ items: (r.tools ?? []).map(mapTool), loading: false });
      } catch (e) {
        if (request !== listSeq) return;
        set({ loading: false, error: errorMessage(e, "工具列表加载失败"), items: [] });
      }
    },

    updateTool: async (key, patch) => {
      set({ error: null });
      try {
        await api(`/api/tools/${key}`, {
          method: "PUT",
          body: JSON.stringify({
            description: patch.description,
            schema: patch.schema,
            agents: patch.agents,
            enabled: patch.enabled,
          }),
        });
        await get().load();
        return true;
      } catch (e) {
        set({ error: errorMessage(e, "工具保存失败") });
        return false;
      }
    },

    toggleToolEnabled: async (tool) => {
      const prev = get().items;
      const nextEnabled = !tool.enabled;
      // 乐观更新:先翻 UI,失败回滚(UI 不谎报状态)
      set({ items: prev.map((t) => (t.key === tool.key ? { ...t, enabled: nextEnabled } : t)), error: null });
      try {
        await api(`/api/tools/${tool.key}`, {
          method: "PUT",
          body: JSON.stringify({
            description: tool.description,
            schema: tool.schema,
            agents: tool.agents,
            enabled: nextEnabled,
          }),
        });
        return true;
      } catch (e) {
        set({ items: prev, error: errorMessage(e, "工具开关更新失败") });
        return false;
      }
    },

    resetTool: async (key) => {
      set({ error: null });
      try {
        await api(`/api/tools/${key}/reset`, { method: "POST" });
        await get().load();
        return true;
      } catch (e) {
        set({ error: errorMessage(e, "恢复默认失败") });
        return false;
      }
    },

    saveCustomTool: async (key, draft) => {
      const invalid = validateCustomDraft(draft, key === null);
      if (invalid) {
        set({ error: invalid });
        return false;
      }
      const body = toolBodyFrom(draft);
      set({ error: null });
      try {
        if (key === null) {
          await api("/api/tools/custom", {
            method: "POST",
            body: JSON.stringify({ key: draft.key.trim(), ...body }),
          });
        } else {
          await api(`/api/tools/custom/${key}`, { method: "PUT", body: JSON.stringify(body) });
        }
        await get().load();
        return true;
      } catch (e) {
        set({ error: errorMessage(e, "自定义工具保存失败") });
        return false;
      }
    },

    deleteCustomTool: async (key) => {
      set({ error: null });
      try {
        await api(`/api/tools/custom/${key}`, { method: "DELETE" });
        await get().load();
        return true;
      } catch (e) {
        set({ error: errorMessage(e, "自定义工具删除失败") });
        return false;
      }
    },

    testCustomTool: async (kind, exec, params) => {
      try {
        const r = await api<{ output?: string; is_error?: boolean }>("/api/tools/custom/test", {
          method: "POST",
          body: JSON.stringify({ kind, exec, params }),
        });
        return { output: r.output ?? "", isError: !!r.is_error };
      } catch (e) {
        // 测试失败上屏(面板展示),不落全局 error
        return { output: errorMessage(e, "测试执行失败"), isError: true };
      }
    },

    detectPython: async () => {
      set({ pythonDetecting: true, error: null });
      try {
        const r = await api<{ python_interpreter?: string }>("/api/settings/python/detect", { method: "POST" });
        const p = r.python_interpreter ?? "";
        set({ pythonDetecting: false, pythonInterpreter: p });
        return p;
      } catch (e) {
        set({ pythonDetecting: false, error: errorMessage(e, "未检测到 python 解释器") });
        return "";
      }
    },

    reset: () => {
      listSeq++;
      set({
        items: [],
        loading: false,
        error: null,
        agents: [],
        captureOn: false,
        pythonDetecting: false,
        pythonInterpreter: "",
      });
    },
  };
});

// ---- 公共 API 再导出(组件/测试统一从 useToolsStore 导入)----
export { filterTools, TOOL_KEY_RE, TOOL_KINDS, toolBodyFrom, validateCustomDraft } from "./tools/toolsDomain";
export type { AgentOption, CustomToolDraft, ToolInfo, ToolKind, ToolTestResult } from "./tools/toolsDomain";
