// stores/useDashboardStore.ts — 仪表盘数据(/api/stats + /api/tasks)。
import { create } from "zustand";
import { ApiError, api } from "../lib/api";

export interface DashboardStats {
  engineMode: string;
  llmConfigured: boolean;
  traffic: number;
  assets: number;
}

export interface TaskSummary {
  id: string;
  name: string;
  status: string;
  findingsTotal: number;
  createdAt: string;
  createdUnix: number;
}

interface RawStats {
  engine_mode?: string;
  llm_configured?: boolean;
  traffic?: number;
  assets?: number;
}

interface RawFindingSeverity {
  critical?: number;
  high?: number;
  medium?: number;
  low?: number;
}

interface RawTask {
  id?: string;
  name?: string;
  status?: string;
  created_at?: string;
  created_unix?: number;
  findings?: RawFindingSeverity;
}

interface RawTaskList {
  tasks?: RawTask[];
  active?: string;
}

interface DashboardState {
  stats: DashboardStats | null;
  tasks: TaskSummary[];
  loading: boolean;
  error: string | null;
  load: () => Promise<void>;
}

function mapTask(t: RawTask): TaskSummary {
  const f = t.findings ?? {};
  return {
    id: t.id ?? "",
    name: t.name || "未命名任务",
    status: t.status ?? "created",
    findingsTotal: (f.critical ?? 0) + (f.high ?? 0) + (f.medium ?? 0) + (f.low ?? 0),
    createdAt: t.created_at ?? "",
    createdUnix: t.created_unix ?? 0,
  };
}

export const useDashboardStore = create<DashboardState>()((set) => ({
  stats: null,
  tasks: [],
  loading: false,
  error: null,

  load: async () => {
    set({ loading: true, error: null });
    try {
      const [rawStats, rawTasks] = await Promise.all([api<RawStats>("/api/stats"), api<RawTaskList>("/api/tasks")]);
      set({
        stats: {
          engineMode: rawStats.engine_mode ?? "idle",
          llmConfigured: rawStats.llm_configured ?? false,
          traffic: rawStats.traffic ?? 0,
          assets: rawStats.assets ?? 0,
        },
        // created_unix 倒序:最近任务在前
        tasks: (rawTasks.tasks ?? []).map(mapTask).sort((a, b) => b.createdUnix - a.createdUnix),
        loading: false,
      });
    } catch (e) {
      set({ loading: false, error: e instanceof ApiError ? e.message : "加载失败" });
    }
  },
}));
