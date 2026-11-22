// stores/useTasksStore.ts — 任务列表/创建/控制/删除 + 分类/归档/模板/批量控制/分页。
// Task 3 扩展:上游交互全集所需的 state/actions;server 契约见 server/server.go 路由注册。
import { create } from "zustand";
import { ApiError, api } from "../lib/api";
import type { TaskArchive, TaskCategory, TaskTemplate } from "../lib/types";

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
  categoryId?: number;
  categoryName?: string;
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
  category_id?: number;
  category_name?: string;
}

interface RawCategory {
  id?: number;
  name?: string;
  task_count?: number;
  created_at?: string;
  updated_at?: string;
}

interface RawTemplate {
  id?: number;
  name?: string;
  description?: string;
  goal?: string;
  remark?: string;
  category_id?: number | null;
  intercept_rules?: unknown[];
  worker_count?: number;
  created_at?: string;
  updated_at?: string;
}

interface RawArchive {
  id?: number;
  task_id?: number;
  state?: string;
  phase?: string;
  progress?: number;
  error?: string;
  warnings?: string[];
  format_version?: number;
  sha256?: string;
  original_size?: number;
  compressed_size?: number;
  task_name?: string;
  task_description?: string;
  task_goal?: string;
  original_status?: string;
  category_id?: number;
  category_name?: string;
  source_task_ids?: number[];
  remaining_timeout_seconds?: number;
  data_counts?: Record<string, number>;
  aggregate_stats?: Record<string, unknown>;
  archived_at?: string;
  requested_at?: string;
  created_at?: string;
  updated_at?: string;
}

export interface CreateTaskInput {
  name?: string; // 可空=未命名
  description: string;
  goal: string;
  seedFirstIntent?: boolean;
  workerCount?: number;
  categoryId?: number | null;
  remark?: string;
}

interface BatchControlItem {
  id?: string;
  ok?: boolean;
  error?: string;
}

export interface BatchControlResult {
  ok: number;
  failed: number;
}

export type BatchControlAction = "pause" | "resume" | "stop";

/** 归档列表默认页大小(上游 TaskArchivesPanel 同款 20)。 */
export const ARCHIVE_PAGE_SIZE = 20;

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
  // ---- 服务端分页参数(brief 钦定 page/limit/total/setPage;server 返回全量时 total=可见总数) ----
  page: number;
  limit: number;
  total: number;
  // ---- 分类 ----
  categories: TaskCategory[];
  categoriesLoading: boolean;
  // ---- 归档 ----
  archives: TaskArchive[];
  archivesTotal: number;
  archivesPage: number;
  archivesLoading: boolean;
  // ---- 模板 ----
  templates: TaskTemplate[];
  // ---- 批量 ----
  batchBusy: boolean;
  load: () => Promise<void>;
  createTask: (input: CreateTaskInput) => Promise<boolean>;
  control: (id: string, action: "pause" | "resume" | "cancel") => Promise<boolean>;
  remove: (id: string) => Promise<boolean>;
  setStatusFilter: (f: StatusFilter) => void;
  setPage: (page: number) => Promise<void>;
  setLimit: (limit: number) => Promise<void>;
  loadCategories: () => Promise<void>;
  createCategory: (name: string) => Promise<TaskCategory | null>;
  renameCategory: (id: number, name: string) => Promise<boolean>;
  deleteCategory: (id: number) => Promise<boolean>;
  moveTaskToCategory: (taskId: string, categoryId: number | null) => Promise<boolean>;
  loadArchives: (params?: { page?: number; size?: number; q?: string; state?: string }) => Promise<void>;
  archiveTasks: (ids: string[]) => Promise<boolean>;
  restoreArchives: (ids: number[]) => Promise<boolean>;
  deleteArchives: (ids: number[]) => Promise<boolean>;
  loadTemplates: () => Promise<void>;
  batchControl: (ids: string[], action: BatchControlAction) => Promise<BatchControlResult>;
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
    categoryId: t.category_id,
    categoryName: t.category_name,
  };
}

function errorMessage(e: unknown, fallback: string): string {
  return e instanceof ApiError ? e.message : fallback;
}

function mapCategory(c: RawCategory): TaskCategory {
  return {
    id: c.id ?? 0,
    name: c.name ?? "",
    taskCount: c.task_count ?? 0,
    createdAt: c.created_at ?? "",
    updatedAt: c.updated_at ?? "",
  };
}

function mapTemplate(t: RawTemplate): TaskTemplate {
  return {
    id: t.id ?? 0,
    name: t.name ?? "",
    description: t.description ?? "",
    goal: t.goal ?? "",
    remark: t.remark ?? "",
    categoryId: t.category_id ?? null,
    interceptRules: Array.isArray(t.intercept_rules) ? (t.intercept_rules as TaskTemplate["interceptRules"]) : [],
    workerCount: t.worker_count ?? 0,
    createdAt: t.created_at ?? "",
    updatedAt: t.updated_at ?? "",
  };
}

function mapArchive(a: RawArchive): TaskArchive {
  return {
    id: a.id ?? 0,
    taskId: a.task_id ?? 0,
    state: (a.state ?? "archive_queued") as TaskArchive["state"],
    phase: a.phase ?? "",
    progress: a.progress ?? 0,
    error: a.error,
    warnings: a.warnings,
    formatVersion: a.format_version ?? 0,
    sha256: a.sha256,
    originalSize: a.original_size ?? 0,
    compressedSize: a.compressed_size ?? 0,
    taskName: a.task_name ?? "",
    taskDescription: a.task_description ?? "",
    taskGoal: a.task_goal ?? "",
    originalStatus: (a.original_status ?? "done") as TaskArchive["originalStatus"],
    categoryId: a.category_id,
    categoryName: a.category_name,
    sourceTaskIds: a.source_task_ids ?? [],
    remainingTimeoutSeconds: a.remaining_timeout_seconds ?? 0,
    dataCounts: a.data_counts ?? {},
    aggregateStats: a.aggregate_stats ?? {},
    archivedAt: a.archived_at,
    requestedAt: a.requested_at ?? "",
    createdAt: a.created_at ?? "",
    updatedAt: a.updated_at ?? "",
  };
}

export const useTasksStore = create<TasksState>()((set, get) => ({
  tasks: [],
  loading: false,
  error: null,
  statusFilter: "all",
  visibleTasks: [],
  statusCounts: { all: 0, created: 0, running: 0, paused: 0, done: 0, failed: 0 },
  page: 1,
  limit: 20,
  total: 0,
  categories: [],
  categoriesLoading: false,
  archives: [],
  archivesTotal: 0,
  archivesPage: 1,
  archivesLoading: false,
  templates: [],
  batchBusy: false,

  load: async () => {
    set({ loading: true, error: null });
    try {
      // 分页参数随请求携带(server 当前返回全量,参数就位以兼容后续服务端分页)
      const r = await api<{ tasks: RawTask[]; active: string }>(
        `/api/tasks?page=${get().page}&limit=${get().limit}`,
      );
      const tasks = (r.tasks ?? []).map(mapTask).sort((a, b) => b.createdUnix - a.createdUnix);
      set({ tasks, total: tasks.length, ...derive(tasks, get().statusFilter), loading: false });
    } catch (e) {
      set({ loading: false, error: errorMessage(e, "加载失败") });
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
    if (input.categoryId != null) body.category_id = input.categoryId;
    if (input.remark) body.remark = input.remark;
    try {
      await api("/api/tasks", { method: "POST", body: JSON.stringify(body) });
      await get().load();
      return true;
    } catch (e) {
      set({ error: errorMessage(e, "创建失败") });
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
      set({ error: errorMessage(e, "操作失败") });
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
      set({ error: errorMessage(e, "删除失败") });
      return false;
    }
  },

  setStatusFilter: (f) => set({ statusFilter: f, ...derive(get().tasks, f) }),

  setPage: async (page) => {
    set({ page: Math.max(1, page) });
    await get().load();
  },

  setLimit: async (limit) => {
    set({ limit: Math.max(1, limit), page: 1 });
    await get().load();
  },

  loadCategories: async () => {
    set({ categoriesLoading: true, error: null });
    try {
      const r = await api<{ categories: RawCategory[] }>("/api/task-categories");
      set({ categories: (r.categories ?? []).map(mapCategory), categoriesLoading: false });
    } catch (e) {
      set({ categoriesLoading: false, error: errorMessage(e, "分类加载失败") });
    }
  },

  createCategory: async (name) => {
    set({ error: null });
    try {
      const c = await api<TaskCategory>("/api/task-categories", {
        method: "POST",
        body: JSON.stringify({ name }),
      });
      set({ categories: [...get().categories, c] });
      return c;
    } catch (e) {
      set({ error: errorMessage(e, "创建分类失败") });
      return null;
    }
  },

  renameCategory: async (id, name) => {
    set({ error: null });
    try {
      const c = await api<TaskCategory>(`/api/task-categories/${id}`, {
        method: "PATCH",
        body: JSON.stringify({ name }),
      });
      set({ categories: get().categories.map((it) => (it.id === id ? c : it)) });
      return true;
    } catch (e) {
      set({ error: errorMessage(e, "重命名失败") });
      return false;
    }
  },

  deleteCategory: async (id) => {
    set({ error: null });
    try {
      await api(`/api/task-categories/${id}`, { method: "DELETE" });
      set({ categories: get().categories.filter((it) => it.id !== id) });
      // 分类删了,其下任务在服务端回到未分类;本地同步,等下一次轮询兜底
      const tasks = get().tasks.map((t) =>
        t.categoryId === id ? { ...t, categoryId: undefined, categoryName: undefined } : t,
      );
      set({ tasks, ...derive(tasks, get().statusFilter) });
      return true;
    } catch (e) {
      set({ error: errorMessage(e, "删除分类失败") });
      return false;
    }
  },

  moveTaskToCategory: async (taskId, categoryId) => {
    set({ error: null });
    try {
      await api("/api/tasks/category/batch", {
        method: "POST",
        body: JSON.stringify({ task_ids: [taskId], category_id: categoryId }),
      });
      // 本地同步:任务卡归组立即生效(轮询兜底)
      const tasks = get().tasks.map((t) =>
        t.id === taskId
          ? {
              ...t,
              categoryId: categoryId ?? undefined,
              categoryName: get().categories.find((c) => c.id === categoryId)?.name,
            }
          : t,
      );
      set({ tasks, ...derive(tasks, get().statusFilter) });
      return true;
    } catch (e) {
      set({ error: errorMessage(e, "归组失败") });
      return false;
    }
  },

  loadArchives: async (params) => {
    const page = params?.page ?? get().archivesPage ?? 1;
    const size = params?.size ?? ARCHIVE_PAGE_SIZE;
    set({ archivesLoading: true, error: null });
    try {
      const qs = new URLSearchParams({ page: String(page), size: String(size) });
      if (params?.q) qs.set("q", params.q);
      if (params?.state) qs.set("state", params.state);
      const r = await api<{ items: RawArchive[]; total: number }>(`/api/task-archives?${qs.toString()}`);
      set({
        archives: (r.items ?? []).map(mapArchive),
        archivesTotal: r.total ?? 0,
        archivesPage: page,
        archivesLoading: false,
      });
    } catch (e) {
      set({ archivesLoading: false, error: errorMessage(e, "归档加载失败") });
    }
  },

  archiveTasks: async (ids) => {
    if (ids.length === 0) return false;
    set({ error: null });
    try {
      await api("/api/tasks/archive/batch", { method: "POST", body: JSON.stringify({ task_ids: ids }) });
      // 归档已排队:本地立即移除(worker 完成前 server 列表仍会返回,轮询兜底)
      const tasks = get().tasks.filter((t) => !ids.includes(t.id));
      set({ tasks, ...derive(tasks, get().statusFilter) });
      return true;
    } catch (e) {
      set({ error: errorMessage(e, "归档失败") });
      return false;
    }
  },

  restoreArchives: async (ids) => {
    if (ids.length === 0) return false;
    set({ error: null });
    try {
      await api("/api/task-archives/restore/batch", { method: "POST", body: JSON.stringify({ archive_ids: ids }) });
      // 恢复排队后任务会重新出现在 /api/tasks,归档行转入 restoring;双刷新
      await Promise.all([get().load(), get().loadArchives()]);
      return true;
    } catch (e) {
      set({ error: errorMessage(e, "恢复失败") });
      return false;
    }
  },

  deleteArchives: async (ids) => {
    if (ids.length === 0) return false;
    set({ error: null });
    try {
      await api("/api/task-archives/delete/batch", { method: "POST", body: JSON.stringify({ archive_ids: ids }) });
      await get().loadArchives();
      return true;
    } catch (e) {
      set({ error: errorMessage(e, "删除归档失败") });
      return false;
    }
  },

  loadTemplates: async () => {
    set({ error: null });
    try {
      const r = await api<{ templates: RawTemplate[] }>("/api/task-templates");
      set({ templates: (r.templates ?? []).map(mapTemplate) });
    } catch (e) {
      set({ error: errorMessage(e, "模板加载失败") });
    }
  },

  batchControl: async (ids, action) => {
    if (ids.length === 0) return { ok: 0, failed: 0 };
    set({ error: null, batchBusy: true });
    try {
      if (action === "stop") {
        // 后端批量控制只支持 pause|resume(server/task_control.go);停止按上游语义逐个 cancel
        let ok = 0;
        let failed = 0;
        for (const id of ids) {
          try {
            await api(`/api/tasks/${id}/control`, { method: "POST", body: JSON.stringify({ action: "cancel" }) });
            ok++;
          } catch {
            failed++;
          }
        }
        await get().load();
        return { ok, failed };
      }
      const r = await api<{ items: BatchControlItem[] }>("/api/tasks/control/batch", {
        method: "POST",
        body: JSON.stringify({ task_ids: ids, action }),
      });
      const items = r.items ?? [];
      const ok = items.filter((it) => it.ok).length;
      await get().load();
      return { ok, failed: items.length - ok };
    } catch (e) {
      set({ error: errorMessage(e, "批量操作失败") });
      return { ok: 0, failed: ids.length };
    } finally {
      set({ batchBusy: false });
    }
  },
}));
