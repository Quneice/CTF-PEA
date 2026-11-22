// stores/useCommandsStore.ts — 工具执行记录(全局,不限工具)。
// server 契约(server/server.go + server/commands.go + db/commands.go):
// - GET /api/commands?task=&q=&page=&size= → {commands, total}(page 0 起;task=exploration id,
//   q 命中工具名或输入;activity 表 tool_use 左联 tool_result)
// - GET /api/commands/stats?task=&q= → {stats:[{tool,total,errors}]}(统计跟随筛选,不分页)
// 无写操作;详情为行数据即取(列表行已含 command/output 全文)。
import { create } from "zustand";
import { ApiError, api } from "../lib/api";
import type { CommandRecord, CommandStats } from "../lib/types";

export const COMMAND_PAGE_SIZES = [25, 50, 100];

/** 表格命令列预览长度(上游 CMD_MAX_LEN)。 */
export const COMMAND_PREVIEW_LEN = 80;

/** 列表 query 拼装(page 入参 1 起,server 0 起)。 */
export function commandQuery(page: number, size: number, task: string, q: string): string {
  const qs = new URLSearchParams();
  qs.set("page", String(Math.max(0, page - 1)));
  qs.set("size", String(size));
  if (task) qs.set("task", task);
  if (q) qs.set("q", q);
  return qs.toString();
}

/** 统计 query(同筛选、不分页:server 只认 task/q)。 */
export function statsQuery(task: string, q: string): string {
  const qs = new URLSearchParams();
  if (task) qs.set("task", task);
  if (q) qs.set("q", q);
  return qs.toString();
}

/** 工具输入展示:Bash 的 {"command":..} 剥壳为裸命令,其余美化 JSON;非 JSON 原样。 */
export function toolInput(raw: string): string {
  try {
    const obj = JSON.parse(raw) as unknown;
    if (obj && typeof obj === "object" && typeof (obj as { command?: unknown }).command === "string") {
      return (obj as { command: string }).command;
    }
    return JSON.stringify(obj, null, 2);
  } catch {
    /* not JSON */
  }
  return raw;
}

/** 表格预览:取首行,超长截断加 …。 */
export function truncateFirstLine(s: string, maxLen: number = COMMAND_PREVIEW_LEN): string {
  const first = s.split("\n")[0];
  if (first.length <= maxLen) return first;
  return `${first.slice(0, maxLen)}…`;
}

interface RawCommand {
  id?: number;
  exploration_id?: number;
  worker?: string;
  tool?: string;
  command?: string;
  output?: string;
  is_error?: boolean;
  created_at?: string;
}

function mapCommand(c: RawCommand): CommandRecord {
  return {
    id: c.id ?? 0,
    explorationId: c.exploration_id ?? 0,
    worker: c.worker ?? "",
    tool: c.tool ?? "",
    command: c.command ?? "",
    output: c.output ?? "",
    isError: c.is_error ?? false,
    createdAt: c.created_at ?? "",
  };
}

function errorMessage(e: unknown, fallback: string): string {
  return e instanceof ApiError ? e.message : fallback;
}

interface CommandsState {
  items: CommandRecord[];
  total: number;
  /** UI 页码,1 起(common/Pagination 契约) */
  page: number;
  pageSize: number;
  /** 搜索框输入值(未生效) */
  query: string;
  /** 已生效关键字(防抖/回车后) */
  appliedQuery: string;
  /** 任务筛选(exploration id 数字串) */
  taskFilter: string;
  loading: boolean;
  error: string | null;
  stats: CommandStats[];
  statsLoading: boolean;
  statsOpen: boolean;
  selected: CommandRecord | null;
  load: () => Promise<void>;
  loadStats: () => Promise<void>;
  setStatsOpen: (open: boolean) => void;
  /** 仅更新输入框值 */
  setQuery: (q: string) => void;
  /** 生效关键字:重置页码并拉取 */
  search: (q: string) => Promise<void>;
  setTaskFilter: (task: string) => Promise<void>;
  setPage: (page: number) => Promise<void>;
  setPageSize: (size: number) => Promise<void>;
  select: (c: CommandRecord | null) => void;
  /** 清空本地状态并作废在途响应(过期响应守卫) */
  reset: () => void;
}

export const useCommandsStore = create<CommandsState>()((set, get) => {
  // 过期响应守卫:筛选逐键/翻页连续触发时,慢的旧响应直接丢弃(先例 useFindingDetailStore)
  let seq = 0;

  return {
    items: [],
    total: 0,
    page: 1,
    pageSize: 50,
    query: "",
    appliedQuery: "",
    taskFilter: "",
    loading: false,
    error: null,
    stats: [],
    statsLoading: false,
    statsOpen: false,
    selected: null,

    load: async () => {
      const request = ++seq;
      set({ loading: true, error: null });
      try {
        const qs = commandQuery(get().page, get().pageSize, get().taskFilter, get().appliedQuery);
        const r = await api<{ commands: RawCommand[]; total: number }>(`/api/commands?${qs}`);
        if (request !== seq) return; // 期间筛选/页码已再变,旧响应作废
        set({ items: (r.commands ?? []).map(mapCommand), total: r.total ?? 0, loading: false });
      } catch (e) {
        if (request !== seq) return;
        set({ loading: false, error: errorMessage(e, "加载失败") });
      }
    },

    loadStats: async () => {
      set({ statsLoading: true, error: null });
      try {
        const qs = statsQuery(get().taskFilter, get().appliedQuery);
        const r = await api<{ stats: CommandStats[] }>(`/api/commands/stats?${qs}`);
        set({ stats: r.stats ?? [], statsLoading: false });
      } catch (e) {
        set({ statsLoading: false, error: errorMessage(e, "统计加载失败") });
      }
    },

    setStatsOpen: (open) => set({ statsOpen: open }),

    setQuery: (q) => set({ query: q }),

    search: async (q) => {
      set({ query: q, appliedQuery: q.trim(), page: 1 });
      await get().load();
    },

    setTaskFilter: async (task) => {
      set({ taskFilter: task.trim(), page: 1 });
      await get().load();
    },

    setPage: async (page) => {
      set({ page: Math.max(1, page) });
      await get().load();
    },

    setPageSize: async (size) => {
      set({ pageSize: Math.max(1, size), page: 1 });
      await get().load();
    },

    select: (c) => set({ selected: c }),

    reset: () => {
      seq++; // 作废在途响应
      set({
        items: [],
        total: 0,
        page: 1,
        pageSize: 50,
        query: "",
        appliedQuery: "",
        taskFilter: "",
        loading: false,
        error: null,
        stats: [],
        statsLoading: false,
        statsOpen: false,
        selected: null,
      });
    },
  };
});
