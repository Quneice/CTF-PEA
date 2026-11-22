// stores/useSyncStore.ts — 资产同步(ScopeSentry 数据源)。
// server 契约(server/sync_scopesentry.go,已 grep 核实):
// - GET /api/sync/scopesentry/status → {exists,configured,enabled,reachable,url?,tools:[]}
// - POST /api/sync/scopesentry/datasource {url,api_key}(空串=仅建/占位;非空才覆盖)→ {id,enabled}
// - GET /api/sync/scopesentry/projects?page=&size=&search= → {projects:[{id,name,logo,AssetCount,tag}],tag:{}}
// - GET /api/sync/scopesentry/tasks?page=&size=&search= → {tasks:[{id,name,status,progress,creatTime,endTime}]}
// - POST /api/sync/scopesentry/sync
//   {dimension:'project'|'task',targets:[],asset_types:[],create_company,page_size?}
//   → {synced:{subdomain,app,service,ip},companies,warnings,errors}
// 维度:project 按 ObjectID 过滤(可勾 create_company 连带建公司+范围),task 按任务名过滤。
// 服务端分页:size 固定 50;上游约定返回行数 < 50 即末页(hasNext)。搜索即重拉(page 归 1)。
import { create } from "zustand";
import { ApiError, api } from "../lib/api";
import type { SSProject, SSTask, SyncResult, SyncStatus } from "../lib/types";

export type SyncDimension = "project" | "task";
export type SyncAssetType = "subdomain" | "service" | "app";

/** 单页条数(server 侧分页;上游同款固定 50) */
export const SYNC_PAGE_SIZE = 50;

/** 资产类型勾选项(POST sync 的 asset_types 值 = key)。 */
export const SYNC_ASSET_TYPES: { key: SyncAssetType; label: string }[] = [
  { key: "subdomain", label: "子域名" },
  { key: "service", label: "服务" },
  { key: "app", label: "Web 应用" },
];

/** 当前维度可勾选的目标 id 集(project=项目 ObjectID,task=任务名)。 */
export function syncRowIds(dimension: SyncDimension, projects: SSProject[], tasks: SSTask[]): string[] {
  return dimension === "project" ? projects.map((p) => p.id) : tasks.map((t) => t.name);
}

function errorMessage(e: unknown, fallback: string): string {
  return e instanceof ApiError ? e.message : fallback;
}

interface RawProject {
  id?: string;
  name?: string;
  logo?: string;
  AssetCount?: number;
  tag?: string;
}

interface RawTask {
  id?: string;
  name?: string;
  status?: number;
  progress?: number;
  creatTime?: string;
  endTime?: string;
}

function mapProject(p: RawProject): SSProject {
  return { id: p.id ?? "", name: p.name ?? "", logo: p.logo, assetCount: p.AssetCount, tag: p.tag };
}

function mapTask(t: RawTask): SSTask {
  return {
    id: t.id ?? "",
    name: t.name ?? "",
    status: t.status,
    progress: t.progress,
    creatTime: t.creatTime,
    endTime: t.endTime,
  };
}

interface SyncState {
  status: SyncStatus | null;
  statusLoading: boolean;
  statusError: string | null;
  dimension: SyncDimension;
  projects: SSProject[];
  tasks: SSTask[];
  /** ScopeSentry 项目标签计数(status 卡旁可复用) */
  tagCounts: Record<string, number>;
  listLoading: boolean;
  listError: string | null;
  search: string;
  /** 服务端分页,1 起 */
  page: number;
  /** 当前行数 == 每页上限 → 可能还有下一页 */
  hasNext: boolean;
  selected: string[];
  assetTypes: Record<SyncAssetType, boolean>;
  /** 项目维度:连带创建公司 + 根域范围(task 维度强制 false) */
  createCompany: boolean;
  syncing: boolean;
  result: SyncResult | null;
  /** 保存数据源/同步失败的错误文案 */
  error: string | null;
  loadStatus: () => Promise<void>;
  /** 保存数据源(url/api_key 空串=仅创建占位行);成功后重拉状态 */
  saveDatasource: (url: string, apiKey: string) => Promise<boolean>;
  /** 切维度:重置页码/搜索/选择并按新维度拉取 */
  setDimension: (d: SyncDimension) => void;
  loadList: () => Promise<void>;
  /** 仅更新输入框草稿(不拉取;DebouncedSearch onChange 用) */
  setQuery: (q: string) => void;
  /** 生效关键字:重置页码并拉取(DebouncedSearch onSearch / 回车用) */
  setSearch: (q: string) => Promise<void>;
  setPage: (p: number) => Promise<void>;
  toggleSelect: (id: string) => void;
  toggleSelectAll: (on: boolean) => void;
  clearSelection: () => void;
  toggleAssetType: (key: SyncAssetType, on: boolean) => void;
  setCreateCompany: (on: boolean) => void;
  /** 校验(已选目标 + 至少一类资产)失败返回 false 且不发请求 */
  runSync: () => Promise<boolean>;
  clearResult: () => void;
  reset: () => void;
}

export const useSyncStore = create<SyncState>()((set, get) => {
  // 过期响应守卫:快速切维度/翻页时,慢的旧列表响应直接丢弃(先例 useSchedulesStore)
  let seq = 0;

  return {
    status: null,
    statusLoading: false,
    statusError: null,
    dimension: "project",
    projects: [],
    tasks: [],
    tagCounts: {},
    listLoading: false,
    listError: null,
    search: "",
    page: 1,
    hasNext: false,
    selected: [],
    assetTypes: { subdomain: true, service: true, app: true },
    createCompany: true,
    syncing: false,
    result: null,
    error: null,

    loadStatus: async () => {
      set({ statusLoading: true, statusError: null });
      try {
        const status = await api<SyncStatus>("/api/sync/scopesentry/status");
        set({ status, statusLoading: false });
      } catch (e) {
        set({ statusLoading: false, statusError: errorMessage(e, "状态加载失败") });
      }
    },

    saveDatasource: async (url, apiKey) => {
      set({ error: null });
      try {
        await api<{ id: number; enabled: boolean }>("/api/sync/scopesentry/datasource", {
          method: "POST",
          body: JSON.stringify({ url: url.trim(), api_key: apiKey.trim() }),
        });
        await get().loadStatus();
        return true;
      } catch (e) {
        set({ error: errorMessage(e, "保存失败") });
        return false;
      }
    },

    setDimension: (d) => {
      if (d === get().dimension) return;
      set({ dimension: d, page: 1, search: "", selected: [], result: null });
      void get().loadList();
    },

    loadList: async () => {
      const { dimension, page, search } = get();
      const q = search.trim();
      const base = dimension === "project" ? "/api/sync/scopesentry/projects" : "/api/sync/scopesentry/tasks";
      const path = `${base}?page=${page}&size=${SYNC_PAGE_SIZE}${q ? `&search=${encodeURIComponent(q)}` : ""}`;
      const request = ++seq;
      set({ listLoading: true, listError: null });
      try {
        if (dimension === "project") {
          const r = await api<{ projects?: RawProject[]; tag?: Record<string, number> }>(path);
          if (request !== seq) return; // 期间已有更新一轮加载,旧响应作废
          const projects = (r.projects ?? []).map(mapProject);
          set({
            projects,
            tasks: [],
            tagCounts: r.tag ?? {},
            listLoading: false,
            hasNext: projects.length >= SYNC_PAGE_SIZE,
          });
        } else {
          const r = await api<{ tasks?: RawTask[] }>(path);
          if (request !== seq) return;
          const tasks = (r.tasks ?? []).map(mapTask);
          set({ tasks, projects: [], listLoading: false, hasNext: tasks.length >= SYNC_PAGE_SIZE });
        }
        // 维度行集合变了,选择里悬空的 id 直接清掉
        const ids = new Set(syncRowIds(get().dimension, get().projects, get().tasks));
        set({ selected: get().selected.filter((id) => ids.has(id)) });
      } catch (e) {
        if (request !== seq) return;
        set({ listLoading: false, listError: errorMessage(e, "列表加载失败") });
      }
    },

    setQuery: (q) => set({ search: q }),

    setSearch: async (q) => {
      set({ search: q, page: 1 });
      await get().loadList();
    },

    setPage: async (p) => {
      const next = Math.max(1, p);
      if (next === get().page) return;
      set({ page: next, selected: [] });
      await get().loadList();
    },

    toggleSelect: (id) => {
      const cur = get().selected;
      set({ selected: cur.includes(id) ? cur.filter((x) => x !== id) : [...cur, id] });
    },

    toggleSelectAll: (on) => {
      if (!on) {
        set({ selected: [] });
        return;
      }
      set({ selected: syncRowIds(get().dimension, get().projects, get().tasks) });
    },

    clearSelection: () => set({ selected: [] }),

    toggleAssetType: (key, on) => {
      set({ assetTypes: { ...get().assetTypes, [key]: on } });
    },

    setCreateCompany: (on) => set({ createCompany: on }),

    runSync: async () => {
      const { dimension, selected, assetTypes, createCompany } = get();
      if (selected.length === 0) {
        set({ error: dimension === "project" ? "请先选择要同步的项目" : "请先选择要同步的任务" });
        return false;
      }
      const assetTypesChosen = Object.entries(assetTypes)
        .filter(([, on]) => on)
        .map(([k]) => k);
      if (assetTypesChosen.length === 0) {
        set({ error: "请至少勾选一种资产类型" });
        return false;
      }
      set({ syncing: true, error: null, result: null });
      try {
        const result = await api<SyncResult>("/api/sync/scopesentry/sync", {
          method: "POST",
          body: JSON.stringify({
            dimension,
            targets: [...selected],
            asset_types: assetTypesChosen,
            create_company: dimension === "project" ? createCompany : false,
          }),
        });
        set({ result, syncing: false });
        return true;
      } catch (e) {
        set({ syncing: false, error: errorMessage(e, "同步失败") });
        return false;
      }
    },

    clearResult: () => set({ result: null }),

    reset: () => {
      seq++; // 作废在途响应
      set({
        status: null,
        statusLoading: false,
        statusError: null,
        dimension: "project",
        projects: [],
        tasks: [],
        tagCounts: {},
        listLoading: false,
        listError: null,
        search: "",
        page: 1,
        hasNext: false,
        selected: [],
        assetTypes: { subdomain: true, service: true, app: true },
        createCompany: true,
        syncing: false,
        result: null,
        error: null,
      });
    },
  };
});
