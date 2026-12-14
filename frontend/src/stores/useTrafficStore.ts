// stores/useTrafficStore.ts — 全局流量列表 store(全局页与详情 traffic tab 共用)。
// server 契约(server/server.go getTraffic* / deleteTraffic*):
// - GET /api/traffic?page&size&task_id&host&method&q&body&path&status&resp_min&resp_max&sort&order
//     → {enabled, proxy, count, total, page, size, exchanges:[…]}
// - GET /api/traffic/hosts?task_id= → {hosts:[{host,count}]}(host 过滤下拉)
// - GET /api/traffic/exchange?id=   → {req, resp}(行选中懒加载原文)
// - DELETE /api/traffic?host=       → {deleted}(host 子串删除:过滤命中即删除范围)
// - DELETE /api/traffic/hosts       body {hosts:[…]}(精确批量)
// - DELETE /api/traffic/all         → {deleted, reclaimed}
// 排序白名单 ts/status/resp_len(traffic/traffic.go sortColumns),偏好走 lib/sortPreference;
// 自动刷新沿用上游 traffic-history.tsx 的 5s 定时,且仅第 1 页(page 0)刷新。
import { create } from "zustand";
import { ApiError, api } from "../lib/api";
import { loadSortPref, saveSortPref, type SortPref } from "../lib/sortPreference";
import type { TrafficDetail, TrafficExchange, TrafficResp } from "../lib/types";

/** 排序偏好 localStorage key(上游为 "traffic-sort",桌面加 ctf-pentest: 前缀)。 */
export const TRAFFIC_SORT_STORAGE_KEY = "ctf-pentest:traffic-sort";
/** 自动刷新间隔:沿用上游 traffic-history.tsx 的 5s。 */
export const TRAFFIC_AUTO_REFRESH_MS = 5000;
/** server 排序白名单(traffic.sortColumns),列表列可排序字段。 */
export const TRAFFIC_SORT_FIELDS = ["ts", "status", "resp_len"] as const;
export type TrafficSortField = (typeof TRAFFIC_SORT_FIELDS)[number];

const DEFAULT_SORT: SortPref = { field: "ts", order: "desc" };

export interface TrafficHostCount {
  host: string;
  count: number;
}

export interface TrafficFilters {
  host: string;
  method: string;
  q: string;
  body: string;
  path: string;
  status: string;
  respMin: string;
  respMax: string;
}

const EMPTY_FILTERS: TrafficFilters = { host: "", method: "", q: "", body: "", path: "", status: "", respMin: "", respMax: "" };

// ---- server 原始形态(snake_case) ----

interface RawExchange {
  id?: string;
  ts?: string;
  host?: string;
  method?: string;
  url?: string;
  status?: number;
  content_type?: string;
  resp_len?: number;
}

function mapExchange(e: RawExchange): TrafficExchange {
  return {
    id: e.id ?? "",
    ts: e.ts ?? "",
    host: e.host ?? "",
    method: e.method ?? "",
    url: e.url ?? "",
    status: Number(e.status ?? 0),
    contentType: e.content_type ?? "",
    respLen: Number(e.resp_len ?? 0),
  };
}

/**
 * 把列表/统计共用的筛选项写入 query:空值跳过,resp_min/resp_max 仅在
 * 可解析为非负数字时携带。纯函数,便于两个 store 复用与测试。
 */
export function putTrafficFilters(p: URLSearchParams, filters: TrafficFilters): void {
  const put = (key: string, value: string) => {
    const v = value.trim();
    if (v) p.set(key, v);
  };
  put("host", filters.host);
  put("method", filters.method);
  put("q", filters.q);
  put("body", filters.body);
  put("path", filters.path);
  put("status", filters.status);
  const min = Number(filters.respMin.trim());
  if (filters.respMin.trim() !== "" && Number.isFinite(min) && min >= 0) p.set("resp_min", String(min));
  const max = Number(filters.respMax.trim());
  if (filters.respMax.trim() !== "" && Number.isFinite(max) && max >= 0) p.set("resp_max", String(max));
}

/**
 * 列表请求 query 拼装(纯函数,便于测试):
 * 空筛选项不进 query;resp_min/resp_max 仅在可解析为非负数字时携带;排序始终携带。
 */
export function trafficQueryParams(s: {
  taskId: string | null;
  page: number;
  size: number;
  filters: TrafficFilters;
  sort: SortPref;
}): string {
  const p = new URLSearchParams();
  p.set("page", String(s.page));
  p.set("size", String(s.size));
  if (s.taskId) p.set("task_id", s.taskId);
  putTrafficFilters(p, s.filters);
  p.set("sort", s.sort.field);
  p.set("order", s.sort.order);
  return p.toString();
}

interface TrafficState {
  /** 当前任务域(null = 全局页);applyScope 切换 */
  taskId: string | null;
  /** 抓包开关/代理地址(头部状态条) */
  enabled: boolean;
  proxy: string;
  /** 全局总数(未过滤;任务域下 server 回填为过滤命中数) */
  count: number;
  /** 当前过滤命中行数(分页用) */
  total: number;
  exchanges: TrafficExchange[];
  /** host 过滤下拉(GET /traffic/hosts,随列表一起刷新) */
  hosts: TrafficHostCount[];
  page: number;
  size: number;
  filters: TrafficFilters;
  /** 排序偏好(localStorage 持久化) */
  sort: SortPref;
  loading: boolean;
  error: string | null;
  /** 行选中懒加载的原始 req/resp */
  detailId: string | null;
  detail: TrafficDetail | null;
  detailLoading: boolean;
  detailError: string | null;
  deleting: boolean;
  deleteError: string | null;
  /** 自动刷新定时器是否在跑 */
  polling: boolean;

  /** 切换作用域(全局页/详情 tab):重置筛选与页码,重新拉取 */
  applyScope: (taskId: string | null) => Promise<void>;
  /** 拉取当前页(自动刷新复用);失败保留上次快照 */
  load: () => Promise<void>;
  /** 写筛选:回到第 1 页并拉取 */
  setFilter: (patch: Partial<TrafficFilters>) => void;
  setPage: (page: number) => void;
  /** 改页大小:回到第 1 页 */
  setSize: (size: number) => void;
  /** 点击列头排序:同列翻转方向,新列默认 desc;写 localStorage */
  setSort: (field: string) => void;
  startAutoRefresh: () => void;
  stopAutoRefresh: () => void;
  /** 行选中懒加载原文(id=null 等价 clearDetail) */
  selectExchange: (id: string) => Promise<void>;
  clearDetail: () => void;
  /** host 子串删除(当前 host 过滤值),返回 deleted;失败返回 null */
  deleteHost: (host: string) => Promise<number | null>;
  /** 精确批量删除,返回 deleted;失败返回 null */
  deleteHosts: (hosts: string[]) => Promise<number | null>;
  /** 清空全部,返回 {deleted, reclaimed};失败返回 null */
  deleteAll: () => Promise<{ deleted: number; reclaimed: number } | null>;
  reset: () => void;
}

export const useTrafficStore = create<TrafficState>()((set, get) => {
  // 过期响应守卫:翻页/切筛选/自动刷新并发时,只有最新一次 load 的响应可落地
  let loadSeq = 0;
  let detailSeq = 0;
  let pollTimer: number | null = null;

  function currentState() {
    const s = get();
    return {
      taskId: s.taskId,
      page: s.page,
      size: s.size,
      filters: s.filters,
      sort: s.sort,
    };
  }

  async function fetchList() {
    const q = trafficQueryParams(currentState());
    const r = await api<TrafficResp & { exchanges?: RawExchange[] }>(`/api/traffic?${q}`);
    return r;
  }

  async function fetchHosts() {
    const taskId = get().taskId;
    const suffix = taskId ? `?task_id=${encodeURIComponent(taskId)}` : "";
    const r = await api<{ hosts?: { host?: string; count?: number }[] }>(`/api/traffic/hosts${suffix}`);
    return (r.hosts ?? []).map((h) => ({ host: h.host ?? "", count: Number(h.count ?? 0) }));
  }

  return {
    taskId: null,
    enabled: false,
    proxy: "",
    count: 0,
    total: 0,
    exchanges: [],
    hosts: [],
    page: 0,
    size: 50,
    filters: EMPTY_FILTERS,
    sort: loadSortPref(TRAFFIC_SORT_STORAGE_KEY) ?? DEFAULT_SORT,
    loading: false,
    error: null,
    detailId: null,
    detail: null,
    detailLoading: false,
    detailError: null,
    deleting: false,
    deleteError: null,
    polling: false,

    applyScope: async (taskId) => {
      set({ taskId, page: 0, filters: EMPTY_FILTERS, detail: null, detailId: null, detailError: null, error: null });
      await get().load();
    },

    load: async () => {
      const mine = ++loadSeq;
      set({ loading: true });
      try {
        const [list, hosts] = await Promise.all([fetchList(), fetchHosts()]);
        if (mine !== loadSeq) return; // 迟到的旧响应丢弃
        set({
          enabled: Boolean(list.enabled),
          proxy: list.proxy ?? "",
          count: Number(list.count ?? 0),
          total: Number(list.total ?? 0),
          // page/size 以本地状态为准(server 回显仅为确认,不回写)
          exchanges: (list.exchanges ?? []).map(mapExchange),
          hosts,
          loading: false,
          error: null,
        });
      } catch (e) {
        if (mine !== loadSeq) return;
        // 保留上次成功快照(上游语义:瞬时刷新失败不清空列表)
        set({ loading: false, error: e instanceof ApiError ? e.message : "加载失败" });
      }
    },

    setFilter: (patch) => {
      set({ filters: { ...get().filters, ...patch }, page: 0 });
      void get().load();
    },

    setPage: (page) => {
      // 边界由 Pagination 的禁用态保证,这里只防负数
      set({ page: Math.max(page, 0), detail: null, detailId: null });
      void get().load();
    },

    setSize: (size) => {
      if (size === get().size) return;
      set({ size, page: 0 });
      void get().load();
    },

    setSort: (field) => {
      const prev = get().sort;
      const sort: SortPref =
        prev.field === field ? { field, order: prev.order === "desc" ? "asc" : "desc" } : { field, order: "desc" };
      set({ sort, page: 0 });
      saveSortPref(TRAFFIC_SORT_STORAGE_KEY, sort);
      void get().load();
    },

    startAutoRefresh: () => {
      if (pollTimer != null) return;
      set({ polling: true });
      pollTimer = setInterval(() => {
        // 仅第 1 页自动刷新(最新一页),翻页回看历史不被拉走
        if (get().page !== 0) return;
        void get().load();
      }, TRAFFIC_AUTO_REFRESH_MS);
    },

    stopAutoRefresh: () => {
      if (pollTimer != null) {
        clearInterval(pollTimer);
        pollTimer = null;
      }
      set({ polling: false });
    },

    selectExchange: async (id) => {
      if (!id) {
        get().clearDetail();
        return;
      }
      const mine = ++detailSeq;
      set({ detailId: id, detail: null, detailLoading: true, detailError: null });
      try {
        const r = await api<TrafficDetail>(`/api/traffic/exchange?id=${encodeURIComponent(id)}`);
        if (mine !== detailSeq) return; // 快速切换行时丢弃迟到的旧详情
        set({ detail: { req: r.req ?? "", resp: r.resp ?? "" }, detailLoading: false });
      } catch (e) {
        if (mine !== detailSeq) return;
        set({
          detail: null,
          detailLoading: false,
          detailError: e instanceof ApiError ? e.message : "加载失败",
        });
      }
    },

    clearDetail: () => {
      detailSeq += 1; // 使在途详情请求失效
      set({ detail: null, detailId: null, detailLoading: false, detailError: null });
    },

    deleteHost: async (host) => {
      const target = host.trim();
      if (!target) return null;
      set({ deleting: true, deleteError: null });
      try {
        const r = await api<{ deleted?: number }>(`/api/traffic?host=${encodeURIComponent(target)}`, { method: "DELETE" });
        set({ deleting: false, page: 0 });
        await get().load();
        return Number(r.deleted ?? 0);
      } catch (e) {
        set({ deleting: false, deleteError: e instanceof ApiError ? e.message : "删除失败" });
        return null;
      }
    },

    deleteHosts: async (hosts) => {
      const list = hosts.map((h) => h.trim()).filter(Boolean);
      if (list.length === 0) return null;
      set({ deleting: true, deleteError: null });
      try {
        const r = await api<{ deleted?: number }>("/api/traffic/hosts", {
          method: "DELETE",
          body: JSON.stringify({ hosts: list }),
        });
        set({ deleting: false, page: 0 });
        await get().load();
        return Number(r.deleted ?? 0);
      } catch (e) {
        set({ deleting: false, deleteError: e instanceof ApiError ? e.message : "删除失败" });
        return null;
      }
    },

    deleteAll: async () => {
      set({ deleting: true, deleteError: null });
      try {
        const r = await api<{ deleted?: number; reclaimed?: number }>("/api/traffic/all", { method: "DELETE" });
        set({ deleting: false, page: 0 });
        await get().load();
        return { deleted: Number(r.deleted ?? 0), reclaimed: Number(r.reclaimed ?? 0) };
      } catch (e) {
        set({ deleting: false, deleteError: e instanceof ApiError ? e.message : "删除失败" });
        return null;
      }
    },

    reset: () => {
      loadSeq += 1;
      detailSeq += 1;
      set({
        taskId: null,
        enabled: false,
        proxy: "",
        count: 0,
        total: 0,
        exchanges: [],
        hosts: [],
        page: 0,
        size: 50,
        filters: EMPTY_FILTERS,
        sort: loadSortPref(TRAFFIC_SORT_STORAGE_KEY) ?? DEFAULT_SORT,
        loading: false,
        error: null,
        detail: null,
        detailId: null,
        detailLoading: false,
        detailError: null,
        deleting: false,
        deleteError: null,
        polling: get().polling,
      });
    },
  };
});
