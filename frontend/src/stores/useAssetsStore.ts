// stores/useAssetsStore.ts — 全局资产库(资产页)数据面。
// 契约(server/server.go 路由注册 + server/assets.go + db/companies.go + db/asset_dsl.go,已 grep 核实):
// - 列表:GET /api/assets?type=&limit=&offset= → {count,total,assets[]}(server JSON 为 snake_case
//   且类型字段名是 type,此处统一映射为桌面版 Asset.kind,计划钦定;limit 上限 200)
// - DSL:GET /api/assets?dsl=…&type=…;server db.ValidateDSL 400 → 中文语法错误,type 是独立参数
//   不是 DSL 字段(components/asset/DslSearch 提示文案已对齐)
// - 计数:GET /api/assets/counts → {root_domain: n, …}(裸 map,Number() 归一)
// - 删除:DELETE /api/assets body {ids:[…]} → {deleted};ids 为空 server 400
// - 探活:POST /api/assets/probe body {ids}|{type,dsl}|{all} → 202 {job};
//   GET /api/assets/probe → {job}(running/done/error + total/done/alive/offline)
// - 公司:GET /api/companies → CompanyWithScope[{…,scope:[ScopeRule],asset_count}];
//   POST /api/companies body {name, logo, scope:[{kind,value}]} → 201 {id,created,scope_added,
//   scope_skipped,scope_invalid,scope_errors?}(重名 409「企业名称已存在」)
// - 公司范围:POST /api/companies/{id}/scope body {scope, reason, reset} —— 增/改两语义靠 body
//   的 reset 字段区分(server addCompanyScope:reset=true 走 UpdateScopeInputsChecked 覆盖,
//   否则 AddScopeInputsChecked 追加)→ {added, skipped, invalid, errors?, warnings?}
//   错误串格式 "{value}: {reason}"(db parseScopeInputs),按值回对编辑框行号
// - 删公司:DELETE /api/companies/{id} body(可选){delete_assets} → {deleted, assets_deleted}
// 页面交互对照 up:web/src/app/(main)/function/assets/page.tsx(6997a46,1344 行):类型页签切换
// 重置分页/搜索/选择;瞬时失败保留上一次公司快照;页码越界回夹。
import { create } from "zustand";
import { api, ApiError } from "../lib/api";
// 资产映射共享层(审查抽取:与 useTaskAssetsStore 逐字重复的 mapAsset/RawAsset 上收 lib,
// 并补 favicon_mmh3/extra 映射);页签常量兼容 re-export,既有消费方(AssetsPage 等)不动
import { mapAsset, type RawAsset } from "../lib/assetMappers";
import { patchAssetAnnotation } from "../lib/api";
import type {
  AssetAnnotationPatch,
  AssetProbeJob,
  AssetTreeNode,
  NetworkPivotOption,
  NetworkSegmentOption,
} from "../lib/types";
import type { ScopeRule } from "../lib/companyScope";
import type { Asset, AssetCounts, AssetKind, Company, CompanyScopeKind, ScopeRow } from "../lib/types";

export { ASSET_KINDS, ASSET_KIND_LABEL } from "../lib/assetMappers";

/** scope 写入的一行失败(line 从 1 起,对应编辑框行号)。 */
export interface ScopeLineFailure {
  line: number;
  value: string;
  reason: string;
}

export interface ScopeSaveResult {
  added: number;
  failed: ScopeLineFailure[];
}

/** scope 写入结果 + server 侧畸形资产警告(既有数据问题,保存本身已成功)。 */
export interface ScopeWriteResult extends ScopeSaveResult {
  warnings?: string[];
}

/** 公司范围写语义:append = 追加(不带 reset),replace = 覆盖(reset: true)。 */
export type ScopeWriteMode = "append" | "replace";

interface RawScopeRow {
  id?: number | string;
  company_id?: number | string;
  kind?: string;
  domain?: string;
  net?: string;
  value?: string;
  raw?: string;
  reason?: string;
}

interface RawCompany {
  id?: number | string;
  name?: string;
  logo?: string | null;
  asset_count?: number | string;
  scope?: RawScopeRow[] | null;
}

/** server CompanyWithScope(snake_case)→ 桌面 Company(camelCase)。 */
function mapCompany(raw: RawCompany): Company {
  return {
    id: Number(raw.id ?? 0),
    name: raw.name ?? "",
    logo: raw.logo || undefined,
    assetCount: Number(raw.asset_count ?? 0),
    scope: (raw.scope ?? []).map(
      (row): ScopeRow => ({
        id: Number(row.id ?? 0),
        companyId: Number(row.company_id ?? 0),
        kind: (row.kind ?? "keyword") as CompanyScopeKind,
        domain: row.domain || undefined,
        net: row.net || undefined,
        value: row.value || undefined,
        raw: row.raw ?? "",
        reason: row.reason || undefined,
      }),
    ),
  };
}

interface RawAssetProbeJob {
  id?: string;
  state?: string;
  total?: number;
  done?: number;
  alive?: number;
  offline?: number;
  errors?: number;
  started_at?: string;
  finished_at?: string;
  last_error?: string;
}

function mapProbeJob(raw: RawAssetProbeJob): AssetProbeJob {
  const state = raw.state === "done" || raw.state === "error" ? raw.state : "running";
  return {
    id: raw.id ?? "",
    state,
    total: Number(raw.total ?? 0),
    done: Number(raw.done ?? 0),
    alive: Number(raw.alive ?? 0),
    offline: Number(raw.offline ?? 0),
    errors: Number(raw.errors ?? 0),
    startedAt: raw.started_at ?? "",
    finishedAt: raw.finished_at || undefined,
    lastError: raw.last_error || undefined,
  };
}

/** 批量探活请求:ids 与 type/dsl/all 二选一。 */
export interface AssetProbeRequest {
  ids?: number[];
  type?: string;
  dsl?: string;
  all?: boolean;
}

/** 资产库结构化筛选(除 DSL 之外的常用条件)。 */
export interface AssetFilters {
  status: "" | "alive" | "offline";
  importance: "" | "high" | "medium" | "low";
  onlineStatus: "" | "online" | "offline" | "unknown";
  activityLevel: "" | "high" | "medium" | "low";
  categoryId: number;
  networkPosition: "" | "external" | "internal" | "unknown";
  accessPathStatus: string;
  hasPrivilege: boolean;
  hasFoothold: boolean;
  companyId: number;
  segmentId: number;
  pivotId: number;
}

export const EMPTY_ASSET_FILTERS: AssetFilters = {
  status: "",
  importance: "",
  onlineStatus: "",
  activityLevel: "",
  categoryId: 0,
  networkPosition: "",
  accessPathStatus: "",
  hasPrivilege: false,
  hasFoothold: false,
  companyId: 0,
  segmentId: 0,
  pivotId: 0,
};

/** 用户 DSL + 结构化筛选 → 一个服务端 DSL 查询串。 */
export function buildAssetQueryDsl(dsl: string, f: AssetFilters): string {
  const user = dsl.trim();
  const extra: string[] = [];
  if (f.status) extra.push(`asset_status="${f.status}"`);
  if (f.importance) extra.push(`importance="${f.importance}"`);
  if (f.onlineStatus) extra.push(`online_status=="${f.onlineStatus}"`);
  if (f.activityLevel) extra.push(`activity_level=="${f.activityLevel}"`);
  if (f.categoryId > 0) extra.push(`category_id==${f.categoryId}`);
  if (f.networkPosition) extra.push(`network_position=="${f.networkPosition}"`);
  if (f.accessPathStatus) extra.push(`access_path_status=="${f.accessPathStatus}"`);
  if (f.hasPrivilege) extra.push(`has_privilege==true`);
  if (f.hasFoothold) extra.push(`has_foothold==true`);
  if (f.companyId > 0) extra.push(`company_id=${f.companyId}`);
  if (f.segmentId > 0) extra.push(`segment_id=${f.segmentId}`);
  if (f.pivotId > 0) extra.push(`via_pivot_id=${f.pivotId}`);
  if (extra.length === 0) return user;
  if (user) extra.unshift(`(${user})`);
  return extra.join(" AND ");
}

interface RawAssetTreeNode {
  key?: string;
  parent?: string;
  kind?: string;
  label?: string;
  asset_id?: number;
  company_id?: number;
  asset_status?: string;
  last_seen?: string;
  segment_id?: number;
  segment_label?: string;
  segment_layer?: string;
  via_pivot_id?: number;
  pivot_kind?: string;
  pivot_status?: string;
  services?: number;
  endpoints?: number;
  findings?: number;
  critical?: number;
  high?: number;
  medium?: number;
  low?: number;
  detail_kind?: string;
  online_status?: string;
  activity_level?: string;
  activity_score?: number;
  network_position?: string;
  primary_category_id?: number;
  category_name?: string;
  privilege_count?: number;
  foothold_count?: number;
  access_path_count?: number;
  privilege_summary?: string;
  summary?: string;
  matched?: boolean;
}

function mapAssetTreeNode(raw: RawAssetTreeNode): AssetTreeNode {
  return {
    key: raw.key ?? "",
    parent: raw.parent || undefined,
    kind: (raw.kind ?? "company") as AssetTreeNode["kind"],
    label: raw.label ?? "",
    assetId: raw.asset_id || undefined,
    companyId: raw.company_id || undefined,
    assetStatus: raw.asset_status || undefined,
    lastSeen: raw.last_seen || undefined,
    segmentId: raw.segment_id || undefined,
    segmentLabel: raw.segment_label || undefined,
    segmentLayer: raw.segment_layer || undefined,
    viaPivotId: raw.via_pivot_id || undefined,
    pivotKind: raw.pivot_kind || undefined,
    pivotStatus: raw.pivot_status || undefined,
    services: raw.services || undefined,
    endpoints: raw.endpoints || undefined,
    findings: raw.findings || undefined,
    critical: raw.critical || undefined,
    high: raw.high || undefined,
    medium: raw.medium || undefined,
    low: raw.low || undefined,
    detailKind: (raw.detail_kind || undefined) as AssetTreeNode["detailKind"],
    onlineStatus: (raw.online_status || undefined) as AssetTreeNode["onlineStatus"],
    activityLevel: (raw.activity_level || undefined) as AssetTreeNode["activityLevel"],
    activityScore: raw.activity_score,
    networkPosition: raw.network_position || undefined,
    primaryCategoryId: raw.primary_category_id || undefined,
    categoryName: raw.category_name || undefined,
    privilegeCount: raw.privilege_count,
    footholdCount: raw.foothold_count,
    accessPathCount: raw.access_path_count,
    privilegeSummary: raw.privilege_summary || undefined,
    summary: raw.summary || undefined,
    matched: raw.matched || undefined,
  };
}

interface RawSegmentOption {
  id?: number;
  label?: string;
  cidr?: string;
  layer?: string;
}

interface RawPivotOption {
  id?: number;
  kind?: string;
  status?: string;
  target_cidr?: string;
  remote_host?: string;
  proxy_url?: string;
}

const PAGE_SIZE = 50;

const messageOf = (e: unknown): string => (e instanceof ApiError ? e.message : "请求失败");

/** 手动拼查询串(URLSearchParams 会把空格编成 +,这里统一 %20 语义)。 */
function enc(value: string | number): string {
  return encodeURIComponent(String(value));
}

/** 组装列表查询:dsl 有值时插在 type 前,末尾 limit/offset。 */
function listQuery(kind: AssetKind, appliedDsl: string, page: number, pageSize: number): string {
  const parts: string[] = [];
  if (appliedDsl) parts.push(`dsl=${enc(appliedDsl)}`);
  parts.push(`type=${enc(kind)}`, `limit=${pageSize}`, `offset=${(page - 1) * pageSize}`);
  return parts.join("&");
}

/** scope 写入响应:{added, skipped, invalid, errors?, warnings?}(errors 串为 "{value}: {reason}")。 */
interface ScopeWriteResponse {
  added?: number;
  skipped?: number;
  invalid?: number;
  errors?: string[];
  warnings?: string[];
}

/** server 错误串 "{value}: {reason}" 按值回对编辑框行号;对不上时落到首行。 */
function mapScopeErrors(errors: string[] | undefined, rules: ScopeRule[]): ScopeLineFailure[] {
  return (errors ?? []).map((text) => {
    const sep = text.indexOf(": ");
    const value = sep >= 0 ? text.slice(0, sep) : text;
    const reason = sep >= 0 ? text.slice(sep + 2) : text;
    const index = rules.findIndex((r) => r.value === value || r.value.trim() === value.trim());
    return { line: index >= 0 ? index + 1 : 1, value, reason };
  });
}

interface AssetsState {
  /** 当前资产类型页签 */
  kind: AssetKind;
  counts: AssetCounts;
  assets: Asset[];
  /** 全量命中数(忽略 limit/offset,server total) */
  total: number;
  /** 1 起(common Pagination 契约) */
  page: number;
  pageSize: number;
  /** DSL 输入框值(未提交) */
  dsl: string;
  /** 已提交生效的 DSL(空白 = 非 DSL 模式) */
  appliedDsl: string;
  dslError: string | null;
  loading: boolean;
  error: string | null;
  companies: Company[];
  companiesLoading: boolean;
  companiesError: string | null;
  /** 结构化筛选(status/importance/company/segment/pivot),与 DSL 叠加 */
  filters: AssetFilters;
  /** 内网筛选下拉选项 */
  segments: NetworkSegmentOption[];
  pivots: NetworkPivotOption[];
  /** 资产树(GET /assets/tree;与列表共用筛选) */
  treeNodes: AssetTreeNode[];
  treeLoading: boolean;
  treeError: string | null;
  treeMatched: number;
  treeTotal: number;
  /** 勾选中的资产 id(批量删除/查看情报) */
  selected: number[];
  deleting: boolean;
  deleteError: string | null;
  /** 新建公司(POST /companies) */
  companyBusy: boolean;
  /** 公司 scope 写入(POST /companies/{id}/scope) */
  scopeSaving: boolean;
  /** 删除公司 */
  companyDeleting: boolean;
  companyDeleteError: string | null;

  /** 首次进入:列表/计数/公司/网络选项并行 */
  load: () => Promise<void>;
  /** 只拉公司列表(GET /companies;导入抽屉等轻量消费方用) */
  loadCompanies: () => Promise<void>;
  /** 拉安全域/跳板下拉选项(GET /network/options) */
  loadNetworkOptions: () => Promise<void>;
  /** 更新结构化筛选并重拉列表 */
  setFilter: (patch: Partial<AssetFilters>) => Promise<void>;
  /** 清空结构化筛选 */
  clearFilters: () => Promise<void>;
  /** 按当前 type + DSL + 筛选拉资产树 */
  loadTree: () => Promise<void>;
  /** 数据变更后统一刷新列表/计数/资产树(删除、标注、探活、导入等) */
  refreshAssets: () => Promise<void>;
  /** 按 id 取单个资产(树节点详情抽屉) */
  fetchAsset: (id: number) => Promise<Asset | null>;
  /** 切换类型页签:重置分页、DSL 搜索与选择(上游语义:各类型 DSL 字段不同) */
  setKind: (kind: AssetKind) => Promise<void>;
  setPage: (page: number) => Promise<void>;
  setPageSize: (size: number) => Promise<void>;
  setDsl: (value: string) => void;
  /** 提交搜索:空白输入视作清除;DSL 非法时 dslError 记录 server 文案 */
  runSearch: () => Promise<void>;
  clearSearch: () => Promise<void>;
  toggleSelect: (id: number) => void;
  /** 已全选 → 全不选;否则把缺的补进选择 */
  toggleSelectAll: (ids: number[]) => void;
  clearSelection: () => void;
  /** 批量删除资产:DELETE /assets {ids};成功返回 server deleted 计数,失败返回 null */
  deleteAssets: (ids: number[]) => Promise<number | null>;
  /** 新建公司:POST /companies {name, scope};重名 409 抛出由调用方展示 */
  createCompany: (name: string, rules: ScopeRule[]) => Promise<ScopeWriteResult>;
  /** 公司范围写入:append 不带 reset / replace 带 reset:true;成功后重拉公司 */
  saveCompanyScope: (companyId: number, rules: ScopeRule[], mode: ScopeWriteMode, reason?: string) => Promise<ScopeWriteResult>;
  /** 删除公司:DELETE /companies/{id} {delete_assets};成功返回 assets_deleted 计数,失败返回 null */
  deleteCompany: (id: number, deleteAssets: boolean) => Promise<number | null>;
  /** 人工标注 PATCH(PATCH /assets/{id});成功后重拉当前列表与计数 */
  patchAnnotation: (id: number, ann: AssetAnnotationPatch) => Promise<boolean>;
  /** 批量探活任务(当前/最近一次);页面轮询 refreshProbe */
  probeJob: AssetProbeJob | null;
  probeStarting: boolean;
  probeError: string | null;
  /** 启动批量探活(POST /assets/probe);同一时间 server 只允许一个任务 */
  startProbe: (req: AssetProbeRequest) => Promise<boolean>;
  /** 读当前/最近探活任务(GET /assets/probe) */
  refreshProbe: () => Promise<void>;
  clearProbe: () => void;
  /** 回到初始态(页面卸载/测试复位用) */
  reset: () => void;
}

export const useAssetsStore = create<AssetsState>()((set, get) => {
  /** 请求序号:快速切页签/翻页时丢弃过期响应(对照上游 assetsRequestRef)。 */
  let listRequest = 0;
  let treeRequest = 0;

  const loadCounts = async (): Promise<void> => {
    const raw = await api<Record<string, number>>("/api/assets/counts");
    const counts: AssetCounts = {};
    for (const [key, value] of Object.entries(raw ?? {})) counts[key] = Number(value ?? 0);
    set({ counts });
  };

  const loadCompanies = async (): Promise<void> => {
    set({ companiesLoading: true });
    try {
      const rows = await api<RawCompany[]>("/api/companies");
      // 置空 companiesError:成功后清掉上一次瞬时失败的提示
      set({ companies: (rows ?? []).map(mapCompany), companiesLoading: false, companiesError: null });
    } catch (e) {
      // 瞬时失败保留上一次成功的公司快照(上游语义)
      set({ companiesLoading: false, companiesError: messageOf(e) });
    }
  };

  const loadNetworkOptions = async (): Promise<void> => {
    try {
      const r = await api<{ segments?: RawSegmentOption[]; pivots?: RawPivotOption[] }>("/api/network/options");
      set({
        segments: (r.segments ?? []).map((s) => ({
          id: Number(s.id ?? 0),
          label: s.label || s.cidr || `#${s.id ?? ""}`,
          cidr: s.cidr ?? "",
          layer: s.layer ?? "",
        })),
        pivots: (r.pivots ?? []).map((p) => ({
          id: Number(p.id ?? 0),
          kind: p.kind ?? "",
          status: p.status ?? "",
          targetCidr: p.target_cidr || undefined,
          remoteHost: p.remote_host || undefined,
          proxyUrl: p.proxy_url || undefined,
        })),
      });
    } catch {
      // filter options are best-effort; the asset list still works without them
    }
  };

  const loadTree = async (): Promise<void> => {
    const { kind, appliedDsl, filters } = get();
    const queryDsl = buildAssetQueryDsl(appliedDsl, filters);
    const request = ++treeRequest;
    set({ treeLoading: true, treeError: null });
    const params = new URLSearchParams();
    params.set("type", kind);
    if (queryDsl) params.set("dsl", queryDsl);
    try {
      const r = await api<{ nodes?: RawAssetTreeNode[]; matched?: number; total?: number }>(
        `/api/assets/tree?${params.toString()}`,
      );
      if (request !== treeRequest) return;
      set({
        treeNodes: (r.nodes ?? []).map(mapAssetTreeNode),
        treeMatched: Number(r.matched ?? 0),
        treeTotal: Number(r.total ?? 0),
        treeLoading: false,
      });
    } catch (e) {
      if (request !== treeRequest) return;
      set({ treeLoading: false, treeError: messageOf(e), treeNodes: [], treeMatched: 0, treeTotal: 0 });
    }
  };

  /** 数据变更后统一刷新:列表 + 计数 + 资产树。页面展示的是树,只刷列表
   *  会让用户继续看到已删除/已修改的旧行。 */
  const refreshAssets = async (): Promise<void> => {
    await Promise.all([loadList(), loadCounts().catch(() => undefined), loadTree()]);
  };

  const loadList = async (allowClamp = true): Promise<void> => {
    const { kind, appliedDsl, filters, page, pageSize } = get();
    const queryDsl = buildAssetQueryDsl(appliedDsl, filters);
    const request = ++listRequest;
    set({ loading: true, error: null });
    try {
      const r = await api<{ count?: number; total?: number; assets?: RawAsset[] }>(
        `/api/assets?${listQuery(kind, queryDsl, page, pageSize)}`,
      );
      if (request !== listRequest) return;
      const totalNum = Number(r.total ?? 0);
      // 删除/缩小结果后页码越界(含结果清空:total=0 → 第 1 页)→ 回夹后重取一次(最多递归一次)
      const maxPage = Math.max(1, Math.ceil(totalNum / pageSize));
      if (allowClamp && page > maxPage) {
        set({ page: maxPage });
        await loadList(false);
        return;
      }
      set({
        assets: (r.assets ?? []).map(mapAsset),
        total: totalNum,
        loading: false,
        dslError: null,
      });
    } catch (e) {
      if (request !== listRequest) return;
      if (queryDsl) {
        // DSL 语法错误:列表清空 + 行内报错(不打断页签浏览)
        set({ assets: [], total: 0, loading: false, dslError: messageOf(e) });
      } else {
        set({ loading: false, error: messageOf(e) });
      }
    }
  };

  return {
    kind: "root_domain",
    counts: {},
    assets: [],
    total: 0,
    page: 1,
    pageSize: PAGE_SIZE,
    dsl: "",
    appliedDsl: "",
    dslError: null,
    loading: false,
    error: null,
    companies: [],
    companiesLoading: false,
    companiesError: null,
    filters: { ...EMPTY_ASSET_FILTERS },
    segments: [],
    pivots: [],
    treeNodes: [],
    treeLoading: false,
    treeError: null,
    treeMatched: 0,
    treeTotal: 0,
    selected: [],
    deleting: false,
    deleteError: null,
    probeJob: null,
    probeStarting: false,
    probeError: null,
    companyBusy: false,
    scopeSaving: false,
    companyDeleting: false,
    companyDeleteError: null,

    load: async () => {
      await Promise.all([
        loadList(),
        loadCounts().catch(() => undefined),
        loadCompanies(),
        loadNetworkOptions(),
      ]);
    },

    loadCompanies,
    loadNetworkOptions,
    loadTree,
    refreshAssets,

    fetchAsset: async (id) => {
      try {
        return mapAsset(await api<RawAsset>(`/api/assets/${id}`));
      } catch {
        return null;
      }
    },

    setFilter: async (patch) => {
      set((s) => ({ filters: { ...s.filters, ...patch }, page: 1, selected: [] }));
      await loadList();
    },

    clearFilters: async () => {
      set({ filters: { ...EMPTY_ASSET_FILTERS }, page: 1, selected: [] });
      await loadList();
    },

    setKind: async (kind) => {
      if (get().kind === kind) return;
      set({ kind, page: 1, dsl: "", appliedDsl: "", dslError: null, assets: [], total: 0, selected: [] });
      await loadList();
    },

    setPage: async (page) => {
      set({ page, error: null });
      await loadList();
    },

    setPageSize: async (size) => {
      set({ pageSize: size, page: 1 });
      await loadList();
    },

    setDsl: (value) => set({ dsl: value, dslError: null }),

    runSearch: async () => {
      const applied = get().dsl.trim();
      set({ appliedDsl: applied, page: 1 });
      await loadList();
    },

    clearSearch: async () => {
      set({ dsl: "", appliedDsl: "", dslError: null, page: 1 });
      await loadList();
    },

    toggleSelect: (id) =>
      set((s) => ({
        selected: s.selected.includes(id) ? s.selected.filter((v) => v !== id) : [...s.selected, id],
      })),

    toggleSelectAll: (ids) =>
      set((s) => {
        const allSelected = ids.length > 0 && ids.every((id) => s.selected.includes(id));
        if (allSelected) return { selected: s.selected.filter((id) => !ids.includes(id)) };
        const merged = new Set(s.selected);
        for (const id of ids) merged.add(id);
        return { selected: [...merged] };
      }),

    clearSelection: () => set({ selected: [] }),

    deleteAssets: async (ids) => {
      set({ deleting: true, deleteError: null });
      try {
        // 空列表交由 server 校验(ids is required),前端不重复设规
        const res = await api<{ deleted?: number }>("/api/assets", {
          method: "DELETE",
          body: JSON.stringify({ ids }),
        });
        set({ deleting: false, selected: [] });
        await refreshAssets();
        return Number(res.deleted ?? 0);
      } catch (e) {
        set({ deleting: false, deleteError: messageOf(e) });
        return null;
      }
    },

    createCompany: async (name, rules) => {
      set({ companyBusy: true });
      try {
        const res = await api<{
          scope_added?: number;
          scope_skipped?: number;
          scope_invalid?: number;
          scope_errors?: string[];
        }>("/api/companies", {
          method: "POST",
          body: JSON.stringify({ name, scope: rules.map((r) => ({ kind: r.kind, value: r.value })) }),
        });
        const result: ScopeWriteResult = {
          added: Number(res.scope_added ?? 0),
          failed: mapScopeErrors(res.scope_errors, rules),
        };
        set({ companyBusy: false });
        // 范围规则可能立刻把存量资产归到新公司,树上的公司名/筛选也要更新。
        await Promise.all([loadCompanies(), refreshAssets()]);
        return result;
      } catch (e) {
        set({ companyBusy: false });
        throw e;
      }
    },

    saveCompanyScope: async (companyId, rules, mode, reason = "") => {
      set({ scopeSaving: true });
      try {
        const payload: Record<string, unknown> = {
          scope: rules.map((r) => ({ kind: r.kind, value: r.value })),
        };
        if (reason) payload.reason = reason;
        // 增/改两语义:覆盖显式带 reset:true;追加不带该字段(server reset 缺省 false)
        if (mode === "replace") payload.reset = true;
        const res = await api<ScopeWriteResponse>(`/api/companies/${companyId}/scope`, {
          method: "POST",
          body: JSON.stringify(payload),
        });
        const result: ScopeWriteResult = {
          added: Number(res.added ?? 0),
          failed: mapScopeErrors(res.errors, rules),
        };
        if ((res.warnings ?? []).length > 0) result.warnings = res.warnings;
        set({ scopeSaving: false });
        await Promise.all([loadCompanies(), refreshAssets()]);
        return result;
      } catch (e) {
        set({ scopeSaving: false });
        throw e;
      }
    },

    deleteCompany: async (id, deleteAssets) => {
      set({ companyDeleting: true, companyDeleteError: null });
      try {
        const res = await api<{ assets_deleted?: number }>(`/api/companies/${id}`, {
          method: "DELETE",
          body: JSON.stringify({ delete_assets: deleteAssets }),
        });
        set({ companyDeleting: false });
        // 删除公司会重算资产归属(delete_assets=true 时连资产一起删):公司/计数/列表/树都重拉
        await Promise.all([loadCompanies(), refreshAssets()]);
        return Number(res.assets_deleted ?? 0);
      } catch (e) {
        set({ companyDeleting: false, companyDeleteError: messageOf(e) });
        return null;
      }
    },

    patchAnnotation: async (id, ann) => {
      try {
        await patchAssetAnnotation(id, ann);
        await refreshAssets();
        return true;
      } catch (e) {
        set({ error: messageOf(e) });
        return false;
      }
    },

    startProbe: async (req) => {
      set({ probeStarting: true, probeError: null });
      try {
        const r = await api<{ job?: RawAssetProbeJob | null }>("/api/assets/probe", {
          method: "POST",
          body: JSON.stringify(req),
        });
        set({ probeJob: r.job ? mapProbeJob(r.job) : null, probeStarting: false });
        return true;
      } catch (e) {
        set({ probeStarting: false, probeError: messageOf(e) });
        return false;
      }
    },

    refreshProbe: async () => {
      try {
        const r = await api<{ job?: RawAssetProbeJob | null }>("/api/assets/probe");
        set({ probeJob: r.job ? mapProbeJob(r.job) : null });
      } catch {
        // best-effort polling: keep the last snapshot rather than surfacing noise
      }
    },

    clearProbe: () => set({ probeJob: null, probeError: null }),

    reset: () => {
      treeRequest++;
      set({
        kind: "root_domain",
        counts: {},
        assets: [],
        total: 0,
        page: 1,
        pageSize: PAGE_SIZE,
        dsl: "",
        appliedDsl: "",
        dslError: null,
        loading: false,
        error: null,
        companies: [],
        companiesLoading: false,
        companiesError: null,
        filters: { ...EMPTY_ASSET_FILTERS },
        segments: [],
        pivots: [],
        treeNodes: [],
        treeLoading: false,
        treeError: null,
        treeMatched: 0,
        treeTotal: 0,
        selected: [],
        deleting: false,
        deleteError: null,
        probeJob: null,
        probeStarting: false,
        probeError: null,
        companyBusy: false,
        scopeSaving: false,
        companyDeleting: false,
        companyDeleteError: null,
      });
    },
  };
});
