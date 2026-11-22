// stores/useSchedulesStore.ts — 计划任务(once/weekly 时间窗;列表/CRUD/启停/立即运行/时间线)。
// server 契约(server/server.go + server/schedules.go + db/schedules.go):
// - GET /api/schedules → {schedules:[DTO]}(snake_case;DTO 附 timezone/server_time/
//   next_start/next_end/run_count/last_run_at,仅 enabled 且未完成的计划带 next_*)
// - GET /api/schedules/{id} → DTO + history:[{id,task_id?,action,success,message,created_at}]
// - POST /api/schedules / PATCH /api/schedules/{id} → scheduleRequest
//   {name,enabled,timezone_mode,schedule_type,run_date,end_date,weekdays,start_time,
//    end_time,start_immediately,task_ids}(规则域无 cron,表单以 server 结构体为准)
// - DELETE /api/schedules/{id};POST /api/schedules/{id}/pause|resume|run-now
// - GET /api/tasks → {tasks:[...]}(绑定任务选择器;任务 id 为数字串,计划绑定用数字)
// 检索/分页在客户端做(上游同款:按名称/周期描述/窗口描述/任务 ID 过滤)。
import { create } from "zustand";
import { ApiError, api } from "../lib/api";
import type { Schedule, ScheduleHistoryEntry } from "../lib/types";
import { describePeriod, describeWindow } from "../lib/scheduleDisplay";

export const SCHEDULE_PAGE_SIZES = [10, 20, 50];

/** 新建/编辑表单草稿(camelCase;提交前经 scheduleBody 转 snake_case)。 */
export interface ScheduleDraft {
  name: string;
  enabled: boolean;
  timezoneMode: "beijing" | "system";
  scheduleType: "once" | "weekly";
  runDate: string;
  endDate: string;
  weekdays: number[];
  startTime: string;
  endTime: string;
  startImmediately: boolean;
  taskIds: number[];
}

export function emptyDraft(): ScheduleDraft {
  return {
    name: "",
    enabled: true,
    timezoneMode: "beijing",
    scheduleType: "weekly",
    runDate: "",
    endDate: "",
    weekdays: [6, 7],
    startTime: "18:00",
    endTime: "",
    startImmediately: false,
    taskIds: [],
  };
}

/** 行 → 表单草稿回填(start/end_time 截 HH:MM)。 */
export function draftFromSchedule(s: Schedule): ScheduleDraft {
  return {
    name: s.name,
    enabled: s.enabled,
    timezoneMode: s.timezoneMode,
    scheduleType: s.scheduleType,
    runDate: s.runDate ?? "",
    endDate: s.endDate ?? "",
    weekdays: [...(s.weekdays ?? [])],
    startTime: (s.startTime ?? "").slice(0, 5),
    endTime: (s.endTime ?? "").slice(0, 5),
    startImmediately: s.startImmediately,
    taskIds: [...(s.taskIds ?? [])],
  };
}

/** 表单 → server scheduleRequest(snake_case 全量字段)。 */
export function scheduleBody(draft: ScheduleDraft): Record<string, unknown> {
  return {
    name: draft.name,
    enabled: draft.enabled,
    timezone_mode: draft.timezoneMode,
    schedule_type: draft.scheduleType,
    run_date: draft.runDate,
    end_date: draft.endDate,
    weekdays: draft.weekdays,
    start_time: draft.startTime,
    end_time: draft.endTime,
    start_immediately: draft.startImmediately,
    task_ids: draft.taskIds,
  };
}

export interface TaskPick {
  id: number;
  name: string;
  description: string;
  status: string;
}

interface RawSchedule {
  id?: number;
  name?: string;
  remark?: string;
  enabled?: boolean;
  timezone_mode?: string;
  schedule_type?: string;
  run_date?: string;
  end_date?: string;
  weekdays?: number[];
  start_time?: string;
  end_time?: string;
  start_immediately?: boolean;
  status?: string;
  last_transition_at?: string;
  last_error?: string;
  timezone?: string;
  run_count?: number;
  last_run_at?: string;
  next_start?: string;
  next_end?: string;
  task_ids?: number[];
  history?: RawHistory[];
}

interface RawHistory {
  id?: number;
  task_id?: number;
  action?: string;
  success?: boolean;
  message?: string;
  created_at?: string;
}

function mapHistory(h: RawHistory): ScheduleHistoryEntry {
  return {
    id: h.id ?? 0,
    taskId: h.task_id,
    action: h.action ?? "",
    success: h.success ?? false,
    message: h.message ?? "",
    createdAt: h.created_at ?? "",
  };
}

function mapSchedule(s: RawSchedule): Schedule {
  return {
    id: s.id ?? 0,
    name: s.name ?? "",
    remark: s.remark,
    enabled: s.enabled ?? true,
    timezoneMode: (s.timezone_mode === "system" ? "system" : "beijing") as Schedule["timezoneMode"],
    timezone: s.timezone,
    scheduleType: (s.schedule_type === "once" ? "once" : "weekly") as Schedule["scheduleType"],
    runDate: s.run_date,
    endDate: s.end_date,
    weekdays: s.weekdays ?? [],
    startTime: s.start_time ?? "",
    endTime: s.end_time,
    startImmediately: s.start_immediately ?? false,
    status: (s.status ?? "waiting") as Schedule["status"],
    lastTransitionAt: s.last_transition_at,
    lastError: s.last_error,
    nextStart: s.next_start,
    nextEnd: s.next_end,
    runCount: s.run_count,
    lastRunAt: s.last_run_at,
    taskIds: s.task_ids ?? [],
    history: s.history?.map(mapHistory),
  };
}

/** 客户端检索:名称/ID/任务 ID/#任务 ID/周期描述/窗口描述 子串命中(大小写不敏感)。 */
export function filterSchedules(items: Schedule[], query: string): Schedule[] {
  const q = query.trim().toLowerCase();
  if (!q) return items;
  return items.filter((item) =>
    [
      item.name,
      String(item.id),
      ...(item.taskIds ?? []).map((id) => String(id)),
      ...(item.taskIds ?? []).map((id) => `#${id}`),
      describePeriod(item),
      describeWindow(item),
    ]
      .join(" ")
      .toLowerCase()
      .includes(q),
  );
}

function errorMessage(e: unknown, fallback: string): string {
  return e instanceof ApiError ? e.message : fallback;
}

/** 由 items/query/page/pageSize 派生可见页(本地检索 + 本地分页)。 */
function derive(items: Schedule[], query: string, page: number, pageSize: number) {
  const filtered = filterSchedules(items, query);
  const start = (page - 1) * pageSize;
  return { filteredTotal: filtered.length, visibleItems: filtered.slice(start, start + pageSize) };
}

interface SchedulesState {
  items: Schedule[];
  /** 绑定任务选择器数据(GET /api/tasks,取 id/名称/描述/状态) */
  tasks: TaskPick[];
  loading: boolean;
  error: string | null;
  query: string;
  /** 本地分页,1 起 */
  page: number;
  pageSize: number;
  /** 派生值:当前页可见行 */
  visibleItems: Schedule[];
  /** 派生值:检索命中总数 */
  filteredTotal: number;
  /** 非空 = 表单打开;editingId 区分新建(null)/编辑 */
  editing: ScheduleDraft | null;
  editingId: number | null;
  saving: boolean;
  selectedIds: number[];
  /** 时间线展开的计划 id(null=收起) */
  expandedId: number | null;
  timelineById: Record<number, Schedule>;
  timelineLoadingId: number | null;
  load: () => Promise<void>;
  setQuery: (q: string) => void;
  setPage: (page: number) => void;
  setPageSize: (size: number) => void;
  startCreate: () => void;
  startEdit: (s: Schedule) => void;
  cancelEdit: () => void;
  /** 创建/编辑;校验失败返回 false 且不发请求 */
  save: (draft: ScheduleDraft) => Promise<boolean>;
  remove: (id: number) => Promise<boolean>;
  runNow: (id: number) => Promise<boolean>;
  pause: (id: number) => Promise<boolean>;
  resume: (id: number) => Promise<boolean>;
  /** 展开/收起时间线;首次展开懒加载 GET /{id} */
  toggleTimeline: (id: number) => Promise<void>;
  /** 作废时间线缓存;展开中则重拉(行内变更后调用) */
  invalidateTimeline: (id: number) => Promise<void>;
  toggleSelect: (id: number, on: boolean) => void;
  toggleSelectAllVisible: (on: boolean) => void;
  clearSelection: () => void;
  bulkRun: () => Promise<number>;
  bulkRemove: () => Promise<boolean>;
  /** 清空本地状态并作废在途响应(过期响应守卫) */
  reset: () => void;
}

export const useSchedulesStore = create<SchedulesState>()((set, get) => {
  // 过期响应守卫:行内操作连续触发 load 时,慢的旧响应直接丢弃(先例 useFindingDetailStore)
  let seq = 0;

  return {
    items: [],
    tasks: [],
    loading: false,
    error: null,
    query: "",
    page: 1,
    pageSize: 10,
    visibleItems: [],
    filteredTotal: 0,
    editing: null,
    editingId: null,
    saving: false,
    selectedIds: [],
    expandedId: null,
    timelineById: {},
    timelineLoadingId: null,

    load: async () => {
      const request = ++seq;
      set({ loading: true, error: null });
      try {
        const [schedRes, taskRes] = await Promise.all([
          api<{ schedules: RawSchedule[] }>("/api/schedules"),
          api<{ tasks: { id?: string; name?: string; description?: string; status?: string }[] }>("/api/tasks"),
        ]);
        if (request !== seq) return; // 期间已有更新一轮加载,旧响应作废
        const items = (schedRes.schedules ?? []).map(mapSchedule);
        const tasks: TaskPick[] = (taskRes.tasks ?? []).map((t) => ({
          id: Number(t.id ?? 0),
          name: t.name || t.description || "未命名任务",
          description: t.description ?? "",
          status: t.status ?? "",
        }));
        set({ items, tasks, loading: false, ...derive(items, get().query, get().page, get().pageSize) });
      } catch (e) {
        if (request !== seq) return;
        set({ loading: false, error: errorMessage(e, "加载失败") });
      }
    },

    setQuery: (q) => {
      set({ query: q, page: 1, ...derive(get().items, q, 1, get().pageSize) });
    },

    setPage: (page) => {
      const p = Math.max(1, page);
      set({ page: p, ...derive(get().items, get().query, p, get().pageSize) });
    },

    setPageSize: (size) => {
      set({ pageSize: Math.max(1, size), page: 1, ...derive(get().items, get().query, 1, Math.max(1, size)) });
    },

    startCreate: () => set({ editing: emptyDraft(), editingId: null }),

    startEdit: (s) => set({ editing: draftFromSchedule(s), editingId: s.id }),

    cancelEdit: () => set({ editing: null, editingId: null }),

    save: async (draft) => {
      if (!draft.name.trim() || !draft.startTime || (draft.scheduleType === "once" ? !draft.runDate : draft.weekdays.length === 0)) {
        set({ error: "请补全计划名称、日期/星期和开始时间" });
        return false;
      }
      set({ saving: true, error: null });
      try {
        const body = JSON.stringify(scheduleBody(draft));
        const id = get().editingId;
        if (id != null) {
          await api(`/api/schedules/${id}`, { method: "PATCH", body });
        } else {
          await api("/api/schedules", { method: "POST", body });
        }
        set({ editing: null, editingId: null, saving: false });
        await get().load();
        return true;
      } catch (e) {
        set({ saving: false, error: errorMessage(e, "保存失败") });
        return false;
      }
    },

    remove: async (id) => {
      set({ error: null });
      try {
        await api(`/api/schedules/${id}`, { method: "DELETE" });
        const timelineById = { ...get().timelineById };
        delete timelineById[id];
        set({
          expandedId: get().expandedId === id ? null : get().expandedId,
          timelineById,
          selectedIds: get().selectedIds.filter((x) => x !== id),
        });
        await get().load();
        return true;
      } catch (e) {
        set({ error: errorMessage(e, "删除失败") });
        return false;
      }
    },

    runNow: async (id) => {
      set({ error: null });
      try {
        const r = await api<{ ok: boolean; started: number; errors?: string[] }>(`/api/schedules/${id}/run-now`, {
          method: "POST",
        });
        const errors = r.errors ?? [];
        await get().invalidateTimeline(id);
        await get().load();
        // 错误提示在 load 之后落盘(load 会清 error,避免提示被刷新吞掉)
        set({ error: errors.length > 0 ? errors.join("; ") : null });
        return true;
      } catch (e) {
        set({ error: errorMessage(e, "立即运行失败") });
        return false;
      }
    },

    pause: async (id) => {
      set({ error: null });
      try {
        await api(`/api/schedules/${id}/pause`, { method: "POST" });
        await get().invalidateTimeline(id);
        await get().load();
        return true;
      } catch (e) {
        set({ error: errorMessage(e, "暂停失败") });
        return false;
      }
    },

    resume: async (id) => {
      set({ error: null });
      try {
        await api(`/api/schedules/${id}/resume`, { method: "POST" });
        await get().invalidateTimeline(id);
        await get().load();
        return true;
      } catch (e) {
        set({ error: errorMessage(e, "启用失败") });
        return false;
      }
    },

    toggleTimeline: async (id) => {
      if (get().expandedId === id) {
        set({ expandedId: null });
        return;
      }
      set({ expandedId: id });
      if (get().timelineById[id]) return;
      set({ timelineLoadingId: id });
      try {
        const d = await api<RawSchedule>(`/api/schedules/${id}`);
        set({ timelineById: { ...get().timelineById, [id]: mapSchedule(d) }, timelineLoadingId: null });
      } catch (e) {
        set({ timelineLoadingId: null, error: errorMessage(e, "时间线加载失败") });
      }
    },

    /** 行内变更后作废时间线缓存;展开中则重拉。 */
    invalidateTimeline: async (id) => {
      const current = { ...get().timelineById };
      if (!current[id]) return;
      delete current[id];
      set({ timelineById: current });
      if (get().expandedId === id) await get().toggleTimeline(id);
    },

    toggleSelect: (id, on) => {
      const current = get().selectedIds;
      set({ selectedIds: on ? (current.includes(id) ? current : [...current, id]) : current.filter((x) => x !== id) });
    },

    toggleSelectAllVisible: (on) => {
      const visible = get().visibleItems.map((s) => s.id);
      if (!on) {
        set({ selectedIds: get().selectedIds.filter((id) => !visible.includes(id)) });
        return;
      }
      set({ selectedIds: [...new Set([...get().selectedIds, ...visible])] });
    },

    clearSelection: () => set({ selectedIds: [] }),

      bulkRun: async () => {
        const ids = [...get().selectedIds];
        if (ids.length === 0) return 0;
        set({ error: null });
        let started = 0;
        const errors: string[] = [];
        const results = await Promise.allSettled(ids.map((id) => api<{ started: number; errors?: string[] }>(`/api/schedules/${id}/run-now`, { method: "POST" })));
        results.forEach((r, i) => {
          if (r.status === "fulfilled") {
            started += r.value.started;
            if (r.value.errors?.length) errors.push(...r.value.errors);
          } else {
            errors.push(`计划 #${ids[i]} 运行失败`);
          }
        });
        set({ selectedIds: [] });
        await get().load();
        set({ error: errors.length > 0 ? errors.join("; ") : null });
        return started;
      },

    bulkRemove: async () => {
      const ids = [...get().selectedIds];
      if (ids.length === 0) return false;
      set({ error: null });
      const results = await Promise.allSettled(ids.map((id) => api(`/api/schedules/${id}`, { method: "DELETE" })));
      const failed = results.filter((r) => r.status === "rejected").length;
      if (failed > 0) set({ error: `已删除 ${ids.length - failed} 个计划,${failed} 个删除失败` });
      const timelineById = { ...get().timelineById };
      for (const id of ids) delete timelineById[id];
      set({
        selectedIds: [],
        timelineById,
        expandedId: get().expandedId != null && ids.includes(get().expandedId!) ? null : get().expandedId,
      });
      await get().load();
      return failed === 0;
    },

    reset: () => {
      seq++; // 作废在途响应
      set({
        items: [],
        tasks: [],
        loading: false,
        error: null,
        query: "",
        page: 1,
        pageSize: 10,
        visibleItems: [],
        filteredTotal: 0,
        editing: null,
        editingId: null,
        saving: false,
        selectedIds: [],
        expandedId: null,
        timelineById: {},
        timelineLoadingId: null,
      });
    },
  };
});
