// stores/useAssetsStore.ts — 全局资产库(资产页)数据面。
// 契约(server/server.go 路由注册 + server/assets.go + db/companies.go + db/asset_dsl.go,已 grep 核实):
// - 列表:GET /api/assets?type=&limit=&offset= → {count,total,assets[]}(server JSON 为 snake_case
//   且类型字段名是 type,此处统一映射为桌面版 Asset.kind,计划钦定;limit 上限 200)
// - DSL:GET /api/assets?dsl=…&type=…;server db.ValidateDSL 400 → 中文语法错误,type 是独立参数
//   不是 DSL 字段(components/asset/DslSearch 提示文案已对齐)
// - 计数:GET /api/assets/counts → {root_domain: n, …}(裸 map,Number() 归一)
// - 删除:DELETE /api/assets body {ids:[…]} → {deleted};ids 为空 server 400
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
import type { ScopeRule } from "../lib/companyScope";
import type { Asset, AssetCounts, AssetKind, Company, CompanyScopeKind, ScopeRow } from "../lib/types";

/** 资产类型页签(顺序与上游一致:根域名 / IP / 子域名 / 应用 / 服务 / 接口)。 */
export const ASSET_KINDS: AssetKind[] = ["root_domain", "ip", "subdomain", "app", "service", "endpoint"];

export const ASSET_KIND_LABEL: Record<AssetKind, string> = {
  root_domain: "根域名",
  ip: "IP",
  subdomain: "子域名",
  app: "应用",
  service: "服务",
  endpoint: "接口",
};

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

interface RawAsset {
  id?: number | string;
  type?: string;
  company_id?: number | null;
  task_ids?: number[];
  domain?: string;
  root_domain?: string;
  ip?: string;
  c_segment?: string;
  port?: number | null;
  icp?: string;
  bound_domains?: string[];
  open_ports?: Array<Record<string, unknown>>;
  record_type?: string;
  record_value?: string[] | string;
  bundle_id?: string;
  app_name?: string;
  category?: string;
  app_description?: string;
  app_icp?: string;
  url?: string;
  service_type?: string;
  service_name?: string;
  status_code?: number | null;
  content_length?: number | null;
  page_title?: string;
  technologies?: string[];
  auth?: Array<Record<string, unknown>>;
  method?: string;
  params?: Array<Record<string, unknown>>;
  last_seen?: string;
  task_source?: string;
  task_source_summary?: string;
  task_source_node_id?: number | null;
}

/** server Asset(snake_case,type)→ 桌面 Asset(camelCase,kind)。 */
function mapAsset(raw: RawAsset): Asset {
  return {
    id: Number(raw.id ?? 0),
    kind: (raw.type ?? "root_domain") as AssetKind,
    companyId: raw.company_id != null ? Number(raw.company_id) : undefined,
    taskIds: raw.task_ids ?? [],
    domain: raw.domain || undefined,
    rootDomain: raw.root_domain || undefined,
    ip: raw.ip || undefined,
    cSegment: raw.c_segment || undefined,
    port: raw.port != null ? Number(raw.port) : undefined,
    icp: raw.icp || undefined,
    boundDomains: raw.bound_domains,
    openPorts: raw.open_ports?.map((p) => ({ port: Number(p.port ?? 0), service: p.service ? String(p.service) : undefined })),
    recordType: raw.record_type || undefined,
    recordValue: raw.record_value,
    bundleId: raw.bundle_id || undefined,
    appName: raw.app_name || undefined,
    category: raw.category || undefined,
    appDescription: raw.app_description || undefined,
    appIcp: raw.app_icp || undefined,
    url: raw.url || undefined,
    serviceType: raw.service_type || undefined,
    serviceName: raw.service_name || undefined,
    statusCode: raw.status_code != null ? Number(raw.status_code) : undefined,
    contentLength: raw.content_length != null ? Number(raw.content_length) : undefined,
    pageTitle: raw.page_title || undefined,
    technologies: raw.technologies,
    auth: raw.auth,
    method: raw.method || undefined,
    params: raw.params,
    lastSeen: raw.last_seen ?? "",
    taskSource: raw.task_source || undefined,
    taskSourceSummary: raw.task_source_summary || undefined,
    taskSourceNodeId: raw.task_source_node_id != null ? Number(raw.task_source_node_id) : undefined,
  };
}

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

  /** 首次进入:列表/计数/公司三路并行 */
  load: () => Promise<void>;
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
  /** 回到初始态(页面卸载/测试复位用) */
  reset: () => void;
}

export const useAssetsStore = create<AssetsState>()((set, get) => {
  /** 请求序号:快速切页签/翻页时丢弃过期响应(对照上游 assetsRequestRef)。 */
  let listRequest = 0;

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

  const loadList = async (allowClamp = true): Promise<void> => {
    const { kind, appliedDsl, page, pageSize } = get();
    const request = ++listRequest;
    set({ loading: true, error: null });
    try {
      const r = await api<{ count?: number; total?: number; assets?: RawAsset[] }>(
        `/api/assets?${listQuery(kind, appliedDsl, page, pageSize)}`,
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
      if (appliedDsl) {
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
    selected: [],
    deleting: false,
    deleteError: null,
    companyBusy: false,
    scopeSaving: false,
    companyDeleting: false,
    companyDeleteError: null,

    load: async () => {
      await Promise.all([loadList(), loadCounts().catch(() => undefined), loadCompanies()]);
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
        await Promise.all([loadList(), loadCounts().catch(() => undefined)]);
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
        await loadCompanies();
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
        await loadCompanies();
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
        // 删除公司会重算资产归属(delete_assets=true 时连资产一起删):公司/计数/列表都重拉
        await Promise.all([loadCompanies(), loadCounts().catch(() => undefined), loadList()]);
        return Number(res.assets_deleted ?? 0);
      } catch (e) {
        set({ companyDeleting: false, companyDeleteError: messageOf(e) });
        return null;
      }
    },

    reset: () =>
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
        selected: [],
        deleting: false,
        deleteError: null,
        companyBusy: false,
        scopeSaving: false,
        companyDeleting: false,
        companyDeleteError: null,
      }),
  };
});
