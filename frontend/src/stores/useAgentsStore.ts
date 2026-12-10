// stores/useAgentsStore.ts — Agent 管理与编辑器(列表/详情/各分区保存/预览/触发器/可见性/配置)。
// 本文件只保留状态形状与 slice 组合;实现拆分在同目录 agents/ 下:
// - agentsDomain.ts   类型/常量/纯函数(triggerBody·validateTriggerDraft·configBody·filterAgents)/DTO 映射
// - agentsGuard.ts    编辑器 epoch 守卫(openEditor 递增;preview/loadTriggers/侧列表落地前比对)
// - editorActions.ts  详情/prompt/wrapup(含 task-timeout)/preview/config
// - bindingActions.ts 可见性/工具绑定/触发器 CRUD/触发策略
// - listActions.ts    列表/创建/删除
// server 契约(逐一 grep 核实,详见 agents/agentsDomain.ts 头注释):
// - GET    /api/agents → {agents:[AgentDTO]}(snake_case;列表附 mcp_count/skill_count/tool_count)
// - POST   /api/agents body {key,name,description};DELETE /api/agents/{key}(内置拒绝)
// - GET    /api/agents/{key} → {agent,prompt,variables,versions,visibility,llm_profiles,wrapup_*,task_timeout_wrapup_*}
// - PUT    /api/agents/{key}/prompt;POST …/prompt/reset;POST …/prompt/preview(恒 200,错误在 body)
// - PUT    …/wrapup;POST …/wrapup/reset;PUT …/wrapup/task-timeout;POST …/wrapup/task-timeout/reset(分端点)
// - PUT    …/config(全字段可选;llm_profile_id 三态:缺省不动/null 解绑/数字绑定)
// - GET/PUT …/visibility;GET/POST …/triggers;PATCH/DELETE /api/triggers/{id};PUT /api/tools/{key}
import { create } from "zustand";
import type { AgentProfile, AgentTrigger } from "../lib/types";
import { createBindingActions } from "./agents/bindingActions";
import {
  type AgentConfigDraft,
  type AgentToolInfo,
  type TriggerBehaviorPatch,
  type TriggerDraft,
} from "./agents/agentsDomain";
import { createDetailGuard } from "./agents/agentsGuard";
import { createEditorActions, emptyEditorFields, type EditorFields } from "./agents/editorActions";
import { createListActions } from "./agents/listActions";

// ---- 状态形状(实现见 agents/ 各 slice;编辑器域字段见 editorActions.ts EditorFields)----

export interface AgentsState extends EditorFields {
  // 列表
  items: AgentProfile[];
  loading: boolean;
  error: string | null;
  query: string;
  /** 新建 agent 在途 */
  saving: boolean;
  /** 删除在途的 key */
  removingKey: string | null;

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
  /** MCP/Skill 可见性整体提交(乐观更新,失败回滚);mcpTools 可选:server id → 工具白名单 */
  setVisibility: (mcp: number[], skill: string[], mcpTools?: Record<string, string[]>) => Promise<boolean>;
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

export const useAgentsStore = create<AgentsState>()((set, get) => {
  // 编辑器 epoch:openEditor/refetchDetail 递增;preview/loadTriggers/侧列表落地前比对
  const guard = createDetailGuard();

  return {
    // 列表域初始值
    items: [],
    loading: false,
    error: null,
    query: "",
    saving: false,
    removingKey: null,
    // 编辑器域初始值(含触发器与侧列表)
    ...emptyEditorFields(),

    // slice:列表/创建/删除
    ...createListActions(set, get),
    // slice:详情/各分区保存/预览/配置
    ...createEditorActions(guard, set, get),
    // slice:可见性/工具绑定/触发器
    ...createBindingActions(guard, set, get),

    reset: () => {
      get().closeEditor(); // 作废在途编辑器域响应并清编辑器/草稿/触发器
      set({
        items: [],
        loading: false,
        error: null,
        query: "",
        saving: false,
        removingKey: null,
        mcpServers: [],
        skills: [],
        tools: [],
        trafficCaptureOn: true,
        webSearchGlobalOn: false,
      });
    },
  };
});

// ---- 公共 API 再导出(组件/测试统一从 useAgentsStore 导入,不感知拆分)----
export {
  AGENT_KEY_RE,
  TRAFFIC_TOOL_KEYS,
  configBody,
  draftFromTrigger,
  emptyTriggerDraft,
  filterAgents,
  triggerBody,
  validateTriggerDraft,
} from "./agents/agentsDomain";
export type {
  AgentConfigDraft,
  AgentEditorDetail,
  AgentToolInfo,
  AgentVisibility,
  LlmProfileOption,
  PreviewResult,
  PromptVar,
  PromptVersion,
  TriggerBehaviorPatch,
  TriggerDraft,
} from "./agents/agentsDomain";
