// stores/useTrafficStatsStore.ts — 流量页「统计」视图的聚合数据。
// server 契约:GET /api/traffic/stats?task_id&host&method&q&body&path&status&resp_min&resp_max
//   → {enabled, proxy, count, hosts, endpoints, first_ts, last_ts, duration_seconds,
//      req_bytes, resp_bytes, total_bytes, protocols[], methods[], addresses[], address_total}
// 与列表共用 putTrafficFilters，保证统计范围和当前筛选/任务域一致。
import { create } from "zustand";
import { ApiError, api } from "../lib/api";
import type {
  TrafficStats,
  TrafficStatsAddress,
  TrafficStatsMethod,
  TrafficStatsProtocol,
} from "../lib/types";
import { putTrafficFilters, type TrafficFilters } from "./useTrafficStore";

/** 统计请求 query：任务域 + 现有筛选项（无分页/排序）。纯函数，便于测试。 */
export function trafficStatsQueryParams(taskId: string | null, filters: TrafficFilters): string {
  const p = new URLSearchParams();
  if (taskId) p.set("task_id", taskId);
  putTrafficFilters(p, filters);
  return p.toString();
}

interface RawProtocol {
  name?: string;
  requests?: number;
  bytes?: number;
}

interface RawMethod {
  name?: string;
  requests?: number;
}

interface RawAddress {
  host?: string;
  requests?: number;
  bytes?: number;
  endpoints?: number;
  last_ts?: number;
}

interface RawStats {
  enabled?: boolean;
  proxy?: string;
  count?: number;
  hosts?: number;
  endpoints?: number;
  first_ts?: number;
  last_ts?: number;
  duration_seconds?: number;
  req_bytes?: number;
  resp_bytes?: number;
  total_bytes?: number;
  protocols?: RawProtocol[];
  methods?: RawMethod[];
  addresses?: RawAddress[];
  address_total?: number;
}

const num = (v: unknown): number => {
  const n = Number(v ?? 0);
  return Number.isFinite(n) ? n : 0;
};

/** snake_case → camelCase；缺失字段回落 0/空数组（与 server 的 ZeroStats 对齐）。 */
export function mapTrafficStats(raw: RawStats | null | undefined): TrafficStats {
  const protocols: TrafficStatsProtocol[] = (raw?.protocols ?? []).map((p) => ({
    name: p.name ?? "",
    requests: num(p.requests),
    bytes: num(p.bytes),
  }));
  const methods: TrafficStatsMethod[] = (raw?.methods ?? []).map((m) => ({
    name: m.name ?? "",
    requests: num(m.requests),
  }));
  const addresses: TrafficStatsAddress[] = (raw?.addresses ?? []).map((a) => ({
    host: a.host ?? "",
    requests: num(a.requests),
    bytes: num(a.bytes),
    endpoints: num(a.endpoints),
    lastTs: num(a.last_ts),
  }));
  return {
    enabled: !!raw?.enabled,
    proxy: raw?.proxy ?? "",
    count: num(raw?.count),
    hosts: num(raw?.hosts),
    endpoints: num(raw?.endpoints),
    firstTs: num(raw?.first_ts),
    lastTs: num(raw?.last_ts),
    durationSeconds: num(raw?.duration_seconds),
    reqBytes: num(raw?.req_bytes),
    respBytes: num(raw?.resp_bytes),
    totalBytes: num(raw?.total_bytes),
    protocols,
    methods,
    addresses,
    addressTotal: num(raw?.address_total),
  };
}

interface TrafficStatsState {
  stats: TrafficStats | null;
  loading: boolean;
  error: string | null;
  /** 按当前任务域与筛选加载；失败保留上次快照 */
  load: (taskId: string | null, filters: TrafficFilters) => Promise<void>;
  reset: () => void;
}

// 过期响应守卫：筛选连续变化时只有最新一次响应可落地。
let loadSeq = 0;

export const useTrafficStatsStore = create<TrafficStatsState>()((set) => ({
  stats: null,
  loading: false,
  error: null,

  load: async (taskId, filters) => {
    const mine = ++loadSeq;
    // 保留上一次错误直到本次成功/失败落地,避免刷新瞬间错误横幅闪烁消失。
    set({ loading: true });
    try {
      const raw = await api<RawStats>(`/api/traffic/stats?${trafficStatsQueryParams(taskId, filters)}`);
      if (mine !== loadSeq) return;
      set({ stats: mapTrafficStats(raw), loading: false, error: null });
    } catch (e) {
      if (mine !== loadSeq) return;
      set({ loading: false, error: e instanceof ApiError ? e.message : "统计加载失败" });
    }
  },

  reset: () => {
    loadSeq++;
    set({ stats: null, loading: false, error: null });
  },
}));
