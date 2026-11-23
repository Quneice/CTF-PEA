// stores/useTaskLlmChainStore.ts — 任务级 LLM profile 链编辑域(Ruling-14 补微任务)。
// 独立文件缘由:useTaskOverviewStore 已 565 行,逼近单文件 ≤600 行上限(任务书逃生口
// 「若行数逼近 600 则链域独立文件」),故链状态与保存 action 落在本文件,不挤占 overview 域。
// 语义(上游参照 git show 6997a46:web/src/components/task-llm-profile-chain.tsx 的
// TaskLLMProfileChain):链 = 有序 profile 列表,决定该任务 planner/worker 模型路由;
// 第一档初始生效,后续为 failover 备份;空链 = 跟随全局(agent-binding/global 兜底)。
//
// 契约(grep server 核实,Ruling-3 留证):
// - 初始链:GET /api/tasks/{id} → TaskDTO(server.go:851 getTask 直接回 DTO,不包裹)
//   字段 `llm_profile_ids`(server/dto.go:64 `json:"llm_profile_ids"`,[]int64 无 omitempty;
//   taskDTO 里 append(make([]int64,0,len…)) 恒非 nil → JSON 恒为数组,空链=[])
// - 保存:PUT /api/tasks/{id}/llm(server.go:910 路由 → updateTaskLLMProfiles server.go:1891)
//   body `{llm_profile_ids: number[]}`;可选 `active_llm_profile_id`(不传 → server 落链首,
//   db/task_context.go:420 activeProfileID==0 时取 profileIDs[0])
//   空链形态:显式 `{llm_profile_ids: []}`。server 解码空数组/省略字段同为 len==0,效果一致
//   (db.ReplaceTaskLLMProfiles 空列表删尽 task_llm_profiles 恢复兜底,db/task_context.go:402-407
//   "An empty list restores the existing agent-binding/global fallback behavior");
//   取显式空数组——语义无歧义、与「链字段恒为数组」的读侧契约对称。
// - server 校验(validateTaskProfileIDs server.go:1874):id 非正/重复 → 400
//   "LLM 配置 id 无效或重复";jev 格式 profile → 400 ErrJevProfileJudgeOnly(仅评审用);
//   active 不在链内 → 400(db/task_context.go:425)。前端候选列表据此过滤 jev 且防重复。
// - 任何生命周期状态(含终态)都可改链(server.go:1893 注释:任务结束后主 Agent 对话仍走链)。
import { create } from "zustand";
import { ApiError, api } from "../lib/api";

/** 把 server 的链字段归一为正数数组;缺字段/null/非数组(防御)一律空链。 */
function mapChain(raw: unknown): number[] {
  if (!Array.isArray(raw)) return [];
  return raw.filter((id): id is number => typeof id === "number" && Number.isFinite(id) && id > 0);
}

/** 本地重排:index 与 index+offset 互换;越界返回原引用(无操作)。不变异原数组。 */
export function moveChainEntry(chain: number[], index: number, offset: -1 | 1): number[] {
  const target = index + offset;
  if (index < 0 || index >= chain.length || target < 0 || target >= chain.length) return chain;
  const next = [...chain];
  [next[index], next[target]] = [next[target], next[index]];
  return next;
}

/** 本地移除:目标不在链内返回原引用(无操作)。不变异原数组。 */
export function removeChainEntry(chain: number[], id: number): number[] {
  if (!chain.includes(id)) return chain;
  return chain.filter((x) => x !== id);
}

interface TaskLlmChainState {
  taskId: string | null;
  /** 当前链(编辑态初值=server 已存链;保存成功后=server 确认值) */
  llmChain: number[];
  loading: boolean;
  saving: boolean;
  /** 保存/加载失败信息(加载失败归一为字符串,不抛出) */
  error: string | null;
  /** 进入:GET /api/tasks/{id} 取 llm_profile_ids 作链初值(过期响应守卫沿 overview 先例) */
  loadChain: (taskId: string) => Promise<void>;
  /** 保存:PUT /api/tasks/{id}/llm body {llm_profile_ids};成功后以响应确认值落链 */
  saveChain: (ids: number[]) => Promise<boolean>;
  close: () => void;
}

export const useTaskLlmChainStore = create<TaskLlmChainState>()((set, get) => ({
  taskId: null,
  llmChain: [],
  loading: false,
  saving: false,
  error: null,

  loadChain: async (taskId) => {
    set({ taskId, loading: true, error: null });
    try {
      const r = await api<Record<string, unknown>>(`/api/tasks/${taskId}`);
      if (get().taskId !== taskId) return; // 期间已切换/关闭任务(沿 useTaskOverviewStore.refresh 先例)
      set({ llmChain: mapChain(r.llm_profile_ids), loading: false });
    } catch (e) {
      if (get().taskId !== taskId) return;
      set({ loading: false, error: e instanceof ApiError ? e.message : "加载任务 LLM 链失败" });
    }
  },

  saveChain: async (ids) => {
    const taskId = get().taskId;
    if (!taskId) return false;
    set({ saving: true, error: null });
    try {
      const r = await api<{ llm_profile_ids?: unknown }>(`/api/tasks/${taskId}/llm`, {
        method: "PUT",
        // 空链显式 [](非省略字段),契约见文件头留证
        body: JSON.stringify({ llm_profile_ids: ids }),
      });
      // 过期响应守卫(沿 loadChain/overview refresh 先例):PUT 在途时已切换/关闭任务,
      // A 的 server 确认值不得落 B 的编辑态,否则会把 A 的链保存到 B(跨任务污染)
      if (get().taskId !== taskId) return false;
      // server 回 {id, llm_profile_ids, active_llm_profile_id, …}(server.go:1929);
      // 以响应确认值落链,响应缺链字段(异常形态)回退本次提交值
      const confirmed = mapChain(r.llm_profile_ids);
      set({ saving: false, llmChain: Array.isArray(r.llm_profile_ids) ? confirmed : [...ids] });
      return true;
    } catch (e) {
      if (get().taskId !== taskId) return false;
      set({ saving: false, error: e instanceof ApiError ? e.message : "保存任务 LLM 链失败" });
      return false;
    }
  },

  close: () => set({ taskId: null, llmChain: [], loading: false, saving: false, error: null }),
}));
