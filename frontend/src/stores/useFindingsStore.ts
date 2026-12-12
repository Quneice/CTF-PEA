// stores/useFindingsStore.ts — 全局发现页:三视图(列表/资产树/case 分组)+ 统计/深挖/处置/导出。
// server 契约(grep 核实:server/server.go 937-960 路由、server/findings_groups.go、
// server/finding_cases.go、db/findings.go、db/finding_assets.go):
// - GET /api/exploration/findings?page&limit&severity&status&vulnclass&task_id&q&sort&time_direction&from&to&asset_scope
//     → {items:FindingDTO,total,page,page_size};无 page/limit → 裸数组(兼容保留)
// - GET /api/exploration/findings/groups?page&limit&同筛选 → {items:[任务组],total,finding_total,page,page_size}
// - GET /api/exploration/findings/asset-tree?同筛选(不含 asset_scope:树不随选中节点塌缩)
//     → {nodes:[...],finding_total,truncated,dropped_kinds}
// - GET /api/exploration/finding-cases?page&limit&同筛选 → {items:[{case?,matched_ids,finding?}],total,page,page_size}
// - GET /api/exploration/findings/stats?同筛选 → {distinct?,total,pending,critical,high,medium,low,vulnclasses,tasks}
// - PATCH /api/exploration/findings/{id} body {status?|severity?|name?|vulnclass?} → FindingDTO
// - POST /api/exploration/findings/{id}/deepen body {description≤4000} → {task_id,intent_id,state,queued}
// - GET /api/exploration/findings/export?scope=filtered|all|selected&format=csv[&ids=]&同筛选 → 文件流(apiDownload)
// 进行中复测(retests/active)不在此处重复拉取:复用 useRetestsStore.loadActive(T4 产出)。
// DTO→VM 形状与映射见 ./findingDto.ts。
import { create } from "zustand";
import { ApiError, api } from "../lib/api";
import { apiDownload } from "../lib/download";
import {
  mapAssetNode,
  mapCaseRow,
  mapFinding,
  mapGroup,
  mapStats,
  num,
  type FindingAssetNodeRow,
  type FindingCaseRowVm,
  type FindingGroupRow,
  type FindingRow,
  type FindingStatsData,
  type RawAssetNode,
  type RawCaseRow,
  type RawFinding,
  type RawGroup,
  type RawStats,
} from "./findingDto";

// 公共 VM 类型从这里透出(组件/测试的历史导入路径不变)
export type {
  FindingRow,
  FindingGroupRow,
  FindingAssetNodeRow,
  FindingStatsData,
  FindingCaseVm,
  FindingCaseRowVm,
} from "./findingDto";

export type FindingsView = "list" | "assetTree" | "cases";

export interface FindingPatchBody {
  status?: string;
  severity?: string;
}

/** 批量处置:ids 精确选择;all + 当前筛选串 = 整个筛选结果。 */
export interface FindingBatchPatchBody {
  ids?: number[];
  all?: boolean;
  status?: string;
  severity?: string;
}

/** 发现页「按公司」筛选选项。 */
export interface FindingCompanyOption {
  id: number;
  name: string;
}

interface FindingsState {
  items: FindingRow[];
  total: number;
  page: number;
  pageSize: number;
  severityFilter: string;
  statusFilter: string;
  /** 漏洞类型 / PoC 类别(server vulnclass,精确匹配) */
  vulnclassFilter: string;
  /** 按漏洞关联资产所属公司筛选;0 = 全部 */
  companyFilter: number;
  /** 公司下拉选项 */
  companies: FindingCompanyOption[];
  query: string;
  /** 日期筛选(RFC3339;"" = 不限) */
  dateFrom: string;
  dateTo: string;
  /** 资产树选中节点 key("" = 全部);列表侧筛选传 asset_scope */
  assetScope: string;
  /** 按任务过滤(分组卡片联动;"" = 全部任务) */
  taskIdFilter: string;
  /** 当前视图;setView 切换并触发该视图的加载 */
  view: FindingsView;
  loading: boolean;
  error: string | null;

  groups: FindingGroupRow[];
  groupsTotal: number;
  groupsFindingTotal: number;
  groupsLoading: boolean;
  groupsError: string | null;

  assetTree: FindingAssetNodeRow[];
  assetTreeTotal: number;
  assetTreeTruncated: boolean;
  assetTreeDroppedKinds: string[];
  assetTreeLoading: boolean;
  assetTreeLoaded: boolean;
  assetTreeError: string | null;

  cases: FindingCaseRowVm[];
  casesTotal: number;
  casesPage: number;
  casesLoading: boolean;
  casesError: string | null;

  stats: FindingStatsData | null;
  statsLoading: boolean;
  statsError: string | null;

  deepening: boolean;
  deepenError: string | null;
  patchError: string | null;
  exporting: boolean;
  exportError: string | null;

  load: () => Promise<void>;
  loadGroups: () => Promise<void>;
  loadAssetTree: () => Promise<void>;
  loadCases: () => Promise<void>;
  loadStats: () => Promise<void>;
  setView: (v: FindingsView) => Promise<void>;
  setPage: (p: number) => void;
  setCasesPage: (p: number) => void;
  setSeverityFilter: (v: string) => void;
  setStatusFilter: (v: string) => void;
  setVulnclassFilter: (v: string) => void;
  setCompanyFilter: (v: number) => void;
  /** 跳转入口初始化:URL ?company= / ?asset_scope=(FindingsPage 挂载时调用) */
  initFromParams: (params: { company?: string; asset_scope?: string }) => void;
  /** 拉公司下拉选项(GET /api/companies;best-effort) */
  loadCompanies: () => Promise<void>;
  setQuery: (v: string) => void;
  setDateRange: (from: string, to: string) => void;
  setAssetScope: (v: string) => void;
  setTaskIdFilter: (v: string) => void;
  /** 深挖:成功返回 true;空描述/失败返回 false(空描述不发请求) */
  deepen: (findingId: string, description: string) => Promise<boolean>;
  /** 处置:status/severity 任一;成功返回回写后的行,失败返回 null */
  patchFinding: (id: string, body: FindingPatchBody) => Promise<FindingRow | null>;
  /** 当前筛选命中的全部 finding id(「全选筛选结果」用;失败返回 null) */
  fetchFilteredIds: () => Promise<number[] | null>;
  /** 批量处置;成功返回更新条数,失败返回 null 并写 patchError */
  batchPatch: (body: FindingBatchPatchBody) => Promise<number | null>;
  /** 导出 CSV(走 apiDownload blob);scope 缺省 filtered 沿用当前筛选 */
  exportCsv: (opts?: { scope?: "filtered" | "all" | "selected"; ids?: string[] }) => Promise<boolean>;
  /** 测试与页面卸载复位 */
  reset: () => void;
}

const INITIAL_MUTATION = {
  deepening: false,
  deepenError: null as string | null,
  patchError: null as string | null,
  exporting: false,
  exportError: null as string | null,
};

const INITIAL_FILTERS = {
  page: 1,
  pageSize: 20,
  severityFilter: "",
  statusFilter: "",
  vulnclassFilter: "",
  companyFilter: 0,
  query: "",
  dateFrom: "",
  dateTo: "",
  assetScope: "",
  taskIdFilter: "",
};

export const useFindingsStore = create<FindingsState>()((set, get) => {
  // 过期响应守卫:每个 loader 的请求序号,响应落地前比对,旧参数的响应直接丢弃
  // (镜像上游 page.tsx 的 request fingerprint;筛选连改/切视图/轮询并发时防旧覆新)。
  const seq = { list: 0, groups: 0, tree: 0, cases: 0, stats: 0 };

  // filterParams:列表/分组/资产树/case/统计/导出共用的筛选串(severity/status/task_id/q/from/to)。
  // asset_scope 仅在资产树视图生效(镜像上游 activeAssetScope = view === "asset" ? assetScope : null):
  // 树本身永不带(不随选中节点塌缩);切回列表/统计/导出不静默缩小范围。
  function filterParams(extra?: { assetScope?: boolean }): URLSearchParams {
    const { severityFilter, statusFilter, vulnclassFilter, companyFilter, taskIdFilter, query, dateFrom, dateTo, assetScope, view } = get();
    const p = new URLSearchParams();
    if (severityFilter) p.set("severity", severityFilter);
    if (statusFilter) p.set("status", statusFilter);
    if (vulnclassFilter) p.set("vulnclass", vulnclassFilter);
    if (companyFilter > 0) p.set("company_id", String(companyFilter));
    if (taskIdFilter) p.set("task_id", taskIdFilter);
    if (query) p.set("q", query);
    if (dateFrom) p.set("from", dateFrom);
    if (dateTo) p.set("to", dateTo);
    if (extra?.assetScope && view === "assetTree" && assetScope) p.set("asset_scope", assetScope);
    return p;
  }

  function message(e: unknown, fallback: string): string {
    return e instanceof ApiError ? e.message : fallback;
  }

  return {
    items: [],
    total: 0,
    ...INITIAL_FILTERS,
    companies: [],
    view: "list",
    loading: false,
    error: null,

    groups: [],
    groupsTotal: 0,
    groupsFindingTotal: 0,
    groupsLoading: false,
    groupsError: null,

    assetTree: [],
    assetTreeTotal: 0,
    assetTreeTruncated: false,
    assetTreeDroppedKinds: [],
    assetTreeLoading: false,
    assetTreeLoaded: false,
    assetTreeError: null,

    cases: [],
    casesTotal: 0,
    casesPage: 1,
    casesLoading: false,
    casesError: null,

    stats: null,
    statsLoading: false,
    statsError: null,

    ...INITIAL_MUTATION,

    load: async () => {
      const request = ++seq.list;
      const { page, pageSize } = get();
      const params = filterParams({ assetScope: true });
      params.set("page", String(page));
      params.set("limit", String(pageSize));
      set({ loading: true, error: null });
      try {
        const res = await api<unknown>(`/api/exploration/findings?${params.toString()}`);
        if (request !== seq.list) return; // 过期响应:丢弃,不覆盖新结果
        // 兼容两种返回:{items,total,...} 分页包装 | 裸数组
        let items: FindingRow[] = [];
        let total = 0;
        if (Array.isArray(res)) {
          items = (res as RawFinding[]).map(mapFinding);
          total = items.length;
        } else if (res && typeof res === "object") {
          const r = res as { items?: RawFinding[]; total?: number };
          items = (r.items ?? []).map(mapFinding);
          total = num(r.total, items.length);
        }
        set({ items, total, loading: false });
      } catch (e) {
        if (request !== seq.list) return;
        set({ loading: false, error: message(e, "加载失败") });
      }
    },

    loadGroups: async () => {
      const request = ++seq.groups;
      const params = filterParams();
      params.set("page", "1");
      params.set("limit", "10");
      set({ groupsLoading: true, groupsError: null });
      try {
        const r = await api<{ items?: RawGroup[]; total?: number; finding_total?: number }>(
          `/api/exploration/findings/groups?${params.toString()}`,
        );
        if (request !== seq.groups) return;
        set({
          groups: (r.items ?? []).map(mapGroup),
          groupsTotal: num(r.total),
          groupsFindingTotal: num(r.finding_total),
          groupsLoading: false,
        });
      } catch (e) {
        if (request !== seq.groups) return;
        set({ groupsLoading: false, groupsError: message(e, "分组加载失败") });
      }
    },

    loadAssetTree: async () => {
      const request = ++seq.tree;
      const params = filterParams();
      set({ assetTreeLoading: true, assetTreeError: null });
      try {
        const r = await api<{ nodes?: RawAssetNode[]; finding_total?: number; truncated?: boolean; dropped_kinds?: string[] }>(
          `/api/exploration/findings/asset-tree?${params.toString()}`,
        );
        if (request !== seq.tree) return;
        set({
          assetTree: (r.nodes ?? []).map(mapAssetNode),
          assetTreeTotal: num(r.finding_total),
          assetTreeTruncated: Boolean(r.truncated),
          assetTreeDroppedKinds: r.dropped_kinds ?? [],
          assetTreeLoading: false,
          assetTreeLoaded: true,
        });
      } catch (e) {
        if (request !== seq.tree) return;
        set({ assetTreeLoading: false, assetTreeError: message(e, "资产树加载失败") });
      }
    },

    loadCases: async () => {
      const request = ++seq.cases;
      const { casesPage } = get();
      const params = filterParams();
      params.set("page", String(Math.max(1, casesPage)));
      params.set("limit", "20");
      set({ casesLoading: true, casesError: null });
      try {
        const r = await api<{ items?: RawCaseRow[]; total?: number }>(
          `/api/exploration/finding-cases?${params.toString()}`,
        );
        if (request !== seq.cases) return;
        set({
          cases: (r.items ?? []).map(mapCaseRow),
          casesTotal: num(r.total),
          casesLoading: false,
        });
      } catch (e) {
        if (request !== seq.cases) return;
        set({ casesLoading: false, casesError: message(e, "case 分组加载失败") });
      }
    },

    loadStats: async () => {
      const request = ++seq.stats;
      const params = filterParams({ assetScope: true });
      set({ statsLoading: true, statsError: null });
      try {
        const r = await api<RawStats>(`/api/exploration/findings/stats?${params.toString()}`);
        if (request !== seq.stats) return;
        set({ stats: mapStats(r), statsLoading: false });
      } catch (e) {
        if (request !== seq.stats) return;
        // 统计条是辅助信息:瞬时失败保留上一次快照(与上游一致)
        set({ statsLoading: false, statsError: message(e, "统计加载失败") });
      }
    },

    setView: async (v) => {
      set({ view: v });
      if (v === "list") await get().load();
      else if (v === "assetTree") await get().loadAssetTree();
      else {
        // case 视图 = 任务分组导航 + case 列表,切进来两组数据都要(否则组导航空转 5s)
        await Promise.all([get().loadCases(), get().loadGroups()]);
      }
    },

    setPage: (p) => set({ page: Math.max(1, p) }),
    setCasesPage: (p) => set({ casesPage: Math.max(1, p) }),
    setSeverityFilter: (v) => set({ severityFilter: v, page: 1, casesPage: 1 }),
    setStatusFilter: (v) => set({ statusFilter: v, page: 1, casesPage: 1 }),
    setVulnclassFilter: (v) => set({ vulnclassFilter: v, page: 1, casesPage: 1 }),
    setCompanyFilter: (v) => set({ companyFilter: Number.isFinite(v) && v > 0 ? v : 0, page: 1, casesPage: 1 }),
    initFromParams: (params) => {
      const company = Number.parseInt(params.company ?? "", 10);
      const assetScope = params.asset_scope?.trim() || "";
      set({
        companyFilter: Number.isFinite(company) && company > 0 ? company : 0,
        assetScope,
        page: 1,
        casesPage: 1,
        // asset_scope 仅在资产树视图生效(filterParams 契约),带它跳转必须切视图,
        // 否则过滤落空 —— 用户会以为跳转坏了
        ...(assetScope ? { view: "assetTree" as const } : {}),
      });
    },

    loadCompanies: async () => {
      try {
        const rows = await api<Array<{ id?: unknown; name?: unknown }>>("/api/companies");
        const companies = (Array.isArray(rows) ? rows : [])
          .map((r) => ({ id: Number(r.id), name: typeof r.name === "string" && r.name ? r.name : `#${r.id}` }))
          .filter((c) => Number.isFinite(c.id) && c.id > 0);
        set({ companies });
      } catch {
        // 下拉选项是辅助信息:失败保留上一次快照,不影响漏洞列表
      }
    },

    setQuery: (v) => set({ query: v, page: 1, casesPage: 1 }),
    setDateRange: (from, to) => set({ dateFrom: from, dateTo: to, page: 1, casesPage: 1 }),
    // 换资产节点等于换结果集,回第一页
    setAssetScope: (v) => set({ assetScope: v, page: 1 }),
    setTaskIdFilter: (v) => set({ taskIdFilter: v, page: 1, casesPage: 1 }),

    deepen: async (findingId, description) => {
      const trimmed = description.trim();
      if (!findingId || !trimmed) return false;
      set({ deepening: true, deepenError: null });
      try {
        await api(`/api/exploration/findings/${encodeURIComponent(findingId)}/deepen`, {
          method: "POST",
          body: JSON.stringify({ description: trimmed }),
        });
        set({ deepening: false });
        return true;
      } catch (e) {
        set({ deepening: false, deepenError: message(e, "深挖发起失败") });
        return false;
      }
    },

    patchFinding: async (id, body) => {
      const payload: FindingPatchBody = {};
      if (body.status) payload.status = body.status;
      if (body.severity) payload.severity = body.severity;
      if (!id || (!payload.status && !payload.severity)) return null;
      set({ patchError: null });
      try {
        const r = await api<RawFinding>(`/api/exploration/findings/${encodeURIComponent(id)}`, {
          method: "PATCH",
          body: JSON.stringify(payload),
        });
        const updated = mapFinding(r);
        set({ items: get().items.map((it) => (it.findingId === updated.findingId ? updated : it)) });
        return updated;
      } catch (e) {
        set({ patchError: message(e, "处置失败") });
        return null;
      }
    },

    fetchFilteredIds: async () => {
      const params = filterParams({ assetScope: true });
      try {
        const r = await api<{ ids?: number[] }>(`/api/exploration/findings/ids?${params.toString()}`);
        return (r.ids ?? [])
          .map((id) => Number(id))
          .filter((id) => Number.isFinite(id) && id > 0);
      } catch (e) {
        set({ patchError: message(e, "加载筛选结果失败") });
        return null;
      }
    },

    batchPatch: async (body) => {
      const payload: FindingBatchPatchBody = {};
      if (body.ids && body.ids.length > 0) payload.ids = body.ids;
      else if (body.all) payload.all = true;
      else {
        set({ patchError: "请先选择要修改的漏洞" });
        return null;
      }
      if (body.status) payload.status = body.status;
      if (body.severity) payload.severity = body.severity;
      if (!payload.status && !payload.severity) {
        set({ patchError: "至少选择要修改的状态或严重度" });
        return null;
      }
      const params = filterParams({ assetScope: true });
      set({ patchError: null });
      try {
        const r = await api<{ updated?: number }>(`/api/exploration/findings/batch?${params.toString()}`, {
          method: "PATCH",
          body: JSON.stringify(payload),
        });
        return num(r.updated);
      } catch (e) {
        set({ patchError: message(e, "批量修改失败") });
        return null;
      }
    },

    exportCsv: async (opts) => {
      const scope = opts?.scope ?? "filtered";
      const p = new URLSearchParams({ format: "csv", scope });
      if (scope === "selected") {
        const ids = (opts?.ids ?? []).map((s) => s.trim()).filter(Boolean);
        if (ids.length === 0) {
          set({ exportError: "请先勾选要导出的漏洞" });
          return false;
        }
        p.set("ids", ids.join(","));
      } else if (scope === "filtered") {
        for (const [k, v] of filterParams({ assetScope: true })) p.set(k, v);
      }
      set({ exporting: true, exportError: null });
      try {
        await apiDownload(`/api/exploration/findings/export?${p.toString()}`);
        set({ exporting: false });
        return true;
      } catch (e) {
        set({ exporting: false, exportError: message(e, "导出失败") });
        return false;
      }
    },

    reset: () => {
      // 复位同时作废全部在途响应(序号推进,旧响应落地时必然过期)
      for (const key of Object.keys(seq) as (keyof typeof seq)[]) seq[key] += 1;
      set({
        items: [],
        total: 0,
        ...INITIAL_FILTERS,
        companies: [],
        view: "list",
        loading: false,
        error: null,
        groups: [],
        groupsTotal: 0,
        groupsFindingTotal: 0,
        groupsLoading: false,
        groupsError: null,
        assetTree: [],
        assetTreeTotal: 0,
        assetTreeTruncated: false,
        assetTreeDroppedKinds: [],
        assetTreeLoading: false,
        assetTreeLoaded: false,
        assetTreeError: null,
        cases: [],
        casesTotal: 0,
        casesPage: 1,
        casesLoading: false,
        casesError: null,
        stats: null,
        statsLoading: false,
        statsError: null,
        ...INITIAL_MUTATION,
      });
    },
  };
});
