// stores/useTasksStore.ts — 任务列表/创建/控制/删除。
import { create } from "zustand";
import { ApiError, api } from "../lib/api";

export interface FindingSeverity {
  critical: number;
  high: number;
  medium: number;
  low: number;
}

export interface TaskRow {
  id: string;
  name: string;
  status: string;
  goal: string;
  description: string;
  paused: boolean;
  createdAt: string;
  createdUnix: number;
  goalsTotal: number;
  goalsMet: number;
  inFlight: number;
  findingsTotal: number;
  findings: FindingSeverity;
}

interface RawTask {
  id?: string;
  name?: string;
  status?: string;
  goal?: string;
  description?: string;
  paused?: boolean;
  created_at?: string;
  created_unix?: number;
  goals_total?: number;
  goals_met?: number;
  in_flight?: number;
  findings?: Partial<FindingSeverity>;
}

export interface CreateTaskInput {
  name?: string; // 可空=未命名
  description: string;
  goal: string;
  seedFirstIntent?: boolean;
  workerCount?: number;
}

const STATUS_KEYS = ["all", "created", "running", "paused", "done", "failed"] as const;
export type StatusFilter = (typeof STATUS_KEYS)[number];

interface TasksState {
  tasks: TaskRow[];
  loading: boolean;
  error: string | null;
  statusFilter: StatusFilter;
  /** 派生值:按状态筛选后的可见列表(tasks/statusFilter 变更时重算) */
  visibleTasks: TaskRow[];
  /** 派生值:各状态计数(含 all) */
  statusCounts: Record<StatusFilter, number>;
  load: () => Promise<void>;
  createTask: (input: CreateTaskInput) => Promise<boolean>;
  control: (id: string, action: "pause" | "resume") => Promise<boolean>;
  remove: (id: string) => Promise<boolean>;
  setStatusFilter: (f: StatusFilter) => void;
}

function derive(tasks: TaskRow[], statusFilter: StatusFilter) {
  const counts = { all: tasks.length, created: 0, running: 0, paused: 0, done: 0, failed: 0 } as Record<StatusFilter, number>;
  for (const t of tasks) {
    if (t.status in counts) (counts as Record<string, number>)[t.status]++;
  }
  return {
    visibleTasks: statusFilter === "all" ? tasks : tasks.filter((t) => t.status === statusFilter),
    statusCounts: counts,
  };
}

function mapTask(t: RawTask): TaskRow {
  const f = t.findings ?? {};
  const findings: FindingSeverity = {
    critical: f.critical ?? 0,
    high: f.high ?? 0,
    medium: f.medium ?? 0,
    low: f.low ?? 0,
  };
  return {
    id: t.id ?? "",
    name: t.name || "未命名任务",
    status: t.status ?? "created",
    goal: t.goal ?? "",
    description: t.description ?? "",
    paused: t.paused ?? false,
    createdAt: t.created_at ?? "",
    createdUnix: t.created_unix ?? 0,
    goalsTotal: t.goals_total ?? 0,
    goalsMet: t.goals_met ?? 0,
    inFlight: t.in_flight ?? 0,
    findingsTotal: findings.critical + findings.high + findings.medium + findings.low,
    findings,
  };
}

export const useTasksStore = create<TasksState>()((set, get) => ({
  tasks: [],
  loading: false,
  error: null,
  statusFilter: "all",
  visibleTasks: [],
  statusCounts: { all: 0, created: 0, running: 0, paused: 0, done: 0, failed: 0 },

  load: async () => {
    set({ loading: true, error: null });
    try {
      const r = await api<{ tasks: RawTask[]; active: string }>("/api/tasks");
      const tasks = (r.tasks ?? []).map(mapTask).sort((a, b) => b.createdUnix - a.createdUnix);
      set({ tasks, ...derive(tasks, get().statusFilter), loading: false });
    } catch (e) {
      set({ loading: false, error: e instanceof ApiError ? e.message : "加载失败" });
    }
  },

  createTask: async (input) => {
    set({ error: null });
    const body: Record<string, unknown> = {
      name: input.name ?? '',
      description: input.description,
      goal: input.goal,
    };
    if (input.seedFirstIntent != null) body.seed_first_intent = input.seedFirstIntent;
    if (input.workerCount != null && input.workerCount > 0) body.worker_count = input.workerCount;
    try {
      await api("/api/tasks", { method: "POST", body: JSON.stringify(body) });
      await get().load();
      return true;
    } catch (e) {
      set({ error: e instanceof ApiError ? e.message : "创建失败" });
      return false;
    }
  },

  control: async (id, action) => {
    set({ error: null });
    try {
      await api(`/api/tasks/${id}/control`, { method: "POST", body: JSON.stringify({ action }) });
      await get().load();
      return true;
    } catch (e) {
      set({ error: e instanceof ApiError ? e.message : "操作失败" });
      return false;
    }
  },

  remove: async (id) => {
    set({ error: null });
    try {
      await api(`/api/tasks/${id}`, { method: "DELETE" });
      const tasks = get().tasks.filter((t) => t.id !== id);
      set({ tasks, ...derive(tasks, get().statusFilter) });
      return true;
    } catch (e) {
      set({ error: e instanceof ApiError ? e.message : "删除失败" });
      return false;
    }
  },

  setStatusFilter: (f) => set({ statusFilter: f, ...derive(get().tasks, f) }),
}));
