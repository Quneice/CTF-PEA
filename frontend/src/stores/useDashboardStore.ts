// stores/useDashboardStore.ts — 仪表盘数据域。
// Phase 1 基座:/api/stats + /api/tasks(load();既有断言语义不变)。
// Task 24 吸收升级(端点形状逐一 grep 核实,轮询分组沿用上游 dashboard/page.tsx 6997a46):
// - 5s 组(loadFast):/api/stats + /api/tasks + /api/system/metrics + 活动流增量
//   (上游 metrics/tasks/stats/activity 都在 5s;待审批 pending 由页面同周期调
//    useApprovalsStore.loadPending,复用已有映射,不在本 store 重复实现)
// - 15s 组(loadSlow):/api/assets/counts + /api/tokens/usage?days=365 +
//   /api/exploration/findings/stats + /api/traffic?page=0&size=50
//   (上游资产计数/usage/流量列表都在 15s;findings 上游拉列表在 5s,桌面用聚合 stats
//    放 15s —— 只做概览卡,不在仪表盘重复发现列表)
// - 活动流:GET /api/exploration/activity?task=<最新任务>&since=<游标>&limit=30,
//   经 lib/activityMerge.mergeActivities 按 seq 去重合并;轮询失败静默保留上次快照。
import { create } from "zustand";
import { ApiError, api } from "../lib/api";
import { mapActivity, mergeActivities } from "../lib/activityMerge";
import type { Activity } from "../lib/types";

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

// ---- Task 24 增量视图 ----

export interface MetricValue {
  used: number;
  total: number;
  percent: number;
}

export interface SystemMetricsView {
  supported: boolean;
  container: boolean;
  timestamp: string;
  cpu: MetricValue;
  memory: MetricValue;
  disk: MetricValue;
  dataDisk: MetricValue;
}

export interface ProfileUsageRow {
  profileName: string;
  calls: number;
  tasks: number;
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
}

export interface DailyUsageRow {
  profileName: string;
  date: string;
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
}

export interface UsageView {
  byProfile: ProfileUsageRow[];
  daily: DailyUsageRow[];
}

export interface FindingOverview {
  total: number;
  pending: number;
  critical: number;
  high: number;
  medium: number;
  low: number;
}

export interface TrafficRecentRow {
  id: string;
  ts: string;
  host: string;
  method: string;
  url: string;
  status: number;
}

/** 活动流环形上限:每次拉最近 30 条,合并后最多保留 60 条展示。 */
export const ACTIVITY_MAX = 60;

/**
 * token usage daily → recharts BarChart 数据(纯函数)。
 * 语义对照上游 dashboard dailyTokenDataNew:date < 截止日的行丢弃;同日跨 profile 聚合
 * input/output/cacheRead;date 升序并截 MM-DD 显示。todayIso 可注入便于测试。
 */
export interface DailyTokenPoint {
  date: string;
  input: number;
  output: number;
  cacheRead: number;
}

export function toDailyChartData(rows: DailyUsageRow[], days: number, todayIso?: string): DailyTokenPoint[] {
  const now = todayIso ? new Date(todayIso) : new Date();
  now.setUTCDate(now.getUTCDate() - days);
  const cutoff = now.toISOString().slice(0, 10);
  const m = new Map<string, DailyTokenPoint>();
  for (const d of rows) {
    if (d.date < cutoff) continue;
    const prev = m.get(d.date) ?? { date: d.date.slice(5), input: 0, output: 0, cacheRead: 0 };
    m.set(d.date, {
      date: prev.date,
      input: prev.input + d.inputTokens,
      output: prev.output + d.outputTokens,
      cacheRead: prev.cacheRead + d.cacheReadTokens,
    });
  }
  return [...m.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([, v]) => v);
}

/** 按 profile 汇总 token 消耗(input/output/cacheRead 与三者总数),降序。 */
export function toProfileTotals(
  rows: ProfileUsageRow[],
): { profileName: string; input: number; output: number; cacheRead: number; total: number }[] {
  return rows
    .map((p) => ({
      profileName: p.profileName || "(未命名)",
      input: p.inputTokens,
      output: p.outputTokens,
      cacheRead: p.cacheReadTokens,
      total: p.inputTokens + p.outputTokens + p.cacheReadTokens,
    }))
    .sort((a, b) => b.total - a.total);
}

// ---- server 原始形态(snake_case) ----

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

interface RawMetricValue {
  used_bytes?: number;
  total_bytes?: number;
  percent?: number;
}

interface RawMetrics {
  supported?: boolean;
  timestamp?: string;
  cpu?: RawMetricValue;
  memory?: RawMetricValue;
  disk?: RawMetricValue;
  data_disk?: RawMetricValue;
  container_metrics?: boolean;
}

interface RawUsage {
  by_profile?: Record<string, unknown>[];
  daily?: Record<string, unknown>[];
}

interface RawFindingStats {
  total?: number;
  pending?: number;
  critical?: number;
  high?: number;
  medium?: number;
  low?: number;
}

interface RawTrafficPage {
  exchanges?: Record<string, unknown>[];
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

function num(v: unknown): number {
  return typeof v === "number" && Number.isFinite(v) ? v : 0;
}

function mapMetricValue(raw?: RawMetricValue): MetricValue {
  return { used: num(raw?.used_bytes), total: num(raw?.total_bytes), percent: num(raw?.percent) };
}

function mapMetrics(raw: RawMetrics): SystemMetricsView {
  return {
    supported: raw.supported === true,
    container: raw.container_metrics === true,
    timestamp: typeof raw.timestamp === "string" ? raw.timestamp : "",
    cpu: mapMetricValue(raw.cpu),
    memory: mapMetricValue(raw.memory),
    disk: mapMetricValue(raw.disk),
    dataDisk: mapMetricValue(raw.data_disk),
  };
}

function mapProfileUsage(p: Record<string, unknown>): ProfileUsageRow {
  const str = (v: unknown): string => (typeof v === "string" ? v : "");
  return {
    profileName: str(p.profile_name),
    calls: num(p.calls),
    tasks: num(p.tasks),
    inputTokens: num(p.input_tokens),
    outputTokens: num(p.output_tokens),
    cacheReadTokens: num(p.cache_read_tokens),
    cacheWriteTokens: num(p.cache_write_tokens),
  };
}

function mapDailyUsage(d: Record<string, unknown>): DailyUsageRow {
  return {
    profileName: typeof d.profile_name === "string" ? d.profile_name : "",
    date: typeof d.date === "string" ? d.date : "",
    inputTokens: num(d.input_tokens),
    outputTokens: num(d.output_tokens),
    cacheReadTokens: num(d.cache_read_tokens),
  };
}

function mapTrafficRow(e: Record<string, unknown>): TrafficRecentRow {
  return {
    id: typeof e.id === "string" ? e.id : "",
    ts: typeof e.ts === "string" ? e.ts : "",
    host: typeof e.host === "string" ? e.host : "",
    method: typeof e.method === "string" ? e.method : "",
    url: typeof e.url === "string" ? e.url : "",
    status: num(e.status),
  };
}

interface DashboardState {
  stats: DashboardStats | null;
  tasks: TaskSummary[];
  loading: boolean;
  error: string | null;
  metrics: SystemMetricsView | null;
  assetCounts: Record<string, number>;
  usage: UsageView | null;
  findingStats: FindingOverview | null;
  trafficRecent: TrafficRecentRow[];
  activity: Activity[];
  activityCursor: number;
  activityTaskId: string;
  load: () => Promise<void>;
  /** 5s 组:stats/tasks/metrics + 活动流增量;失败静默保留上次快照 */
  loadFast: () => Promise<void>;
  /** 15s 组:资产计数/usage/发现统计/流量近况;失败静默保留上次快照 */
  loadSlow: () => Promise<void>;
}

export const useDashboardStore = create<DashboardState>()((set, get) => ({
  stats: null,
  tasks: [],
  loading: false,
  error: null,
  metrics: null,
  assetCounts: {},
  usage: null,
  findingStats: null,
  trafficRecent: [],
  activity: [],
  activityCursor: 0,
  activityTaskId: "",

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

  loadFast: async () => {
    try {
      const [rawStats, rawTasks, rawMetrics] = await Promise.all([
        api<RawStats>("/api/stats"),
        api<RawTaskList>("/api/tasks"),
        api<RawMetrics>("/api/system/metrics"),
      ]);
      const tasks = (rawTasks.tasks ?? []).map(mapTask).sort((a, b) => b.createdUnix - a.createdUnix);
      set({
        stats: {
          engineMode: rawStats.engine_mode ?? "idle",
          llmConfigured: rawStats.llm_configured ?? false,
          traffic: rawStats.traffic ?? 0,
          assets: rawStats.assets ?? 0,
        },
        tasks,
        metrics: mapMetrics(rawMetrics),
      });
      // 活动流跟随最新任务:任务切换(或首轮)重置游标从头拉;无任务清空且不发请求
      const newest = tasks[0];
      if (!newest) {
        set({ activity: [], activityCursor: 0, activityTaskId: "" });
        return;
      }
      const reset = get().activityTaskId !== newest.id;
      const since = reset ? 0 : get().activityCursor;
      const r = await api<{ items?: unknown[]; cursor?: number }>(
        `/api/exploration/activity?task=${encodeURIComponent(newest.id)}&since=${since}&limit=30`,
      );
      const incoming = (r.items ?? []).map(mapActivity).filter((a): a is Activity => a != null);
      const base = reset ? [] : get().activity;
      set({
        activity: mergeActivities(base, incoming).slice(-ACTIVITY_MAX),
        activityCursor: num(r.cursor) || since,
        activityTaskId: newest.id,
      });
    } catch {
      // 轮询失败静默(上游语义):保留上次快照,不惊动整页
    }
  },

  loadSlow: async () => {
    try {
      const [rawCounts, rawUsage, rawFindings, rawTraffic] = await Promise.all([
        api<Record<string, unknown>>("/api/assets/counts"),
        api<RawUsage>("/api/tokens/usage?days=365"),
        api<RawFindingStats>("/api/exploration/findings/stats"),
        api<RawTrafficPage>("/api/traffic?page=0&size=50"),
      ]);
      const counts: Record<string, number> = {};
      for (const [k, v] of Object.entries(rawCounts)) counts[k] = num(v);
      set({
        assetCounts: counts,
        usage: {
          byProfile: (rawUsage.by_profile ?? []).map(mapProfileUsage),
          daily: (rawUsage.daily ?? []).map(mapDailyUsage),
        },
        findingStats: {
          total: num(rawFindings.total),
          pending: num(rawFindings.pending),
          critical: num(rawFindings.critical),
          high: num(rawFindings.high),
          medium: num(rawFindings.medium),
          low: num(rawFindings.low),
        },
        trafficRecent: (rawTraffic.exchanges ?? []).map(mapTrafficRow),
      });
    } catch {
      // 静默:慢组失败保留上次快照
    }
  },
}));
