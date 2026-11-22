// stores/useTaskAssetsStore.ts — 任务域资产(assets tab)数据面。
// 契约(server/server.go 路由注册 + server/assets.go + server/task_assets.go + db/asset_dsl.go,已 grep 核实):
// - 列表:GET /api/assets?task_id=&[dsl=]&type=&limit=&offset= → {count,total,assets[]}
//   (server 无 GET /api/tasks/{id}/assets,任务域变体即 /assets?task_id;server JSON 为
//    snake_case 且类型字段名是 type,此处统一映射为桌面版 Asset.kind,计划钦定)
// - DSL:GET /api/assets?task_id=&dsl=…&type=…;server db.ValidateDSL 400 → 中文语法错误,
//   字段/操作符见 components/asset/DslSearch 的提示文案(type 是独立参数,不是 DSL 字段)
// - 计数:GET /api/assets/counts?task_id= → {root_domain: n, …}(裸 map,不包 envelope)
// - 绑定:POST /api/tasks/{id}/assets body {asset_ids, source_summary}
//   (server normalizeTaskAssetSource 强制 summary 非空,source 固定 manual)→ {requested,attached,existing}
// - 解绑:DELETE /api/tasks/{id}/assets/{assetID} → {detached};未关联 → 404
// - 意图锚点资产:GET /api/tasks/{id}/intent-assets → {assets: IntentAsset[]}
// - scope:POST /api/tasks/{id}/scope 单条 body {kind, value, reason?}。server AddAgentScope 认
//   company|root_domain|subdomain|ip|cidr|icp|keyword(不认 domain)→ lib/companyScope 的 domain
//   归类映射为 root_domain;server 无逐行回报的批量端点,批量导入 = 逐条 POST + 逐行失败回报
//   (POST /tasks/{id}/assets 的 {scope:[…]} 是全或无一的原子批量,拿不到逐行成败,故不采用)
import { create } from "zustand";
import { api, ApiError } from "../lib/api";
import { parseScopeText, type ScopeRule } from "../lib/companyScope";
import type { Asset, AssetCounts, AssetKind } from "../lib/types";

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

/** 资产关联来源标签(对照 up:web/src/lib/task-assets.ts 的 TASK_ASSET_SOURCE_LABELS)。 */
export const ASSET_SOURCE_LABEL: Record<string, string> = {
  agent: "Agent 发现",
  anchor: "黑板锚点",
  api: "资产 API",
  company: "企业关联",
  legacy: "历史关联",
  manual: "人工加入",
  system: "系统关联",
  task: "任务初始化",
};

export function assetSourceLabel(source: string): string {
  return ASSET_SOURCE_LABEL[source] ?? source;
}

/** 意图锚点资产一行(server IntentAsset 的 camel 映射)。 */
export interface IntentAssetRef {
  intentId: string;
  assetId: string;
  kind: string;
  label: string;
  source: string;
  sourceSummary: string;
  sourceNodeId?: string;
  sourceTaskId: string;
  inherited: boolean;
}

/** scope 批量导入的一行失败(line 从 1 起,对应编辑框行号)。 */
export interface ScopeLineFailure {
  line: number;
  value: string;
  reason: string;
}

export interface ScopeImportResult {
  added: number;
  failed: ScopeLineFailure[];
}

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

interface RawIntentAsset {
  intent_id?: number | string;
  asset_id?: number | string;
  type?: string;
  label?: string;
  source?: string;
  source_summary?: string;
  source_node_id?: number | string | null;
  source_task_id?: number | string;
  inherited?: boolean;
}

function mapIntentAsset(raw: RawIntentAsset): IntentAssetRef {
  return {
    intentId: String(raw.intent_id ?? ""),
    assetId: String(raw.asset_id ?? ""),
    kind: raw.type ?? "",
    label: raw.label ?? "",
    source: raw.source || "anchor",
    sourceSummary: raw.source_summary ?? "",
    sourceNodeId: raw.source_node_id != null && raw.source_node_id !== "" ? String(raw.source_node_id) : undefined,
    sourceTaskId: String(raw.source_task_id ?? ""),
    inherited: Boolean(raw.inherited),
  };
}

/**
 * server task_scope 认 company|root_domain|subdomain|ip|cidr|icp|keyword,不认 domain;
 * 文本行没有「子域」粒度,域名(含 URL)统一落 root_domain(server 会取根域)。
 */
export function taskScopeKind(rule: ScopeRule): string {
  return rule.kind === "domain" ? "root_domain" : rule.kind;
}

const PAGE_SIZE = 50;

interface TaskAssetsState {
  taskId: string | null;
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
  /** 意图锚点资产(来源标签) */
  intentAssets: IntentAssetRef[];
  intentLoading: boolean;
  /** scope 批量导入 */
  importing: boolean;
  importResult: ScopeImportResult | null;
  /** 绑定已有资产 */
  attachBusy: boolean;
  attachError: string | null;
  detachBusyId: number | null;
  detachError: string | null;
  /** 绑定抽屉的全局资产候选(无 task_id 的 /assets 搜索) */
  candidates: Asset[];
  candidatesLoading: boolean;
  candidatesError: string | null;

  open: (taskId: string) => Promise<void>;
  refresh: () => Promise<void>;
  /** 切换类型页签:重置分页与 DSL 搜索(上游语义:各类型 DSL 字段不同) */
  setKind: (kind: AssetKind) => Promise<void>;
  setPage: (page: number) => Promise<void>;
  setPageSize: (size: number) => Promise<void>;
  setDsl: (value: string) => void;
  /** 提交搜索:空白输入视作清除;DSL 非法时 dslError 记录 server 文案 */
  runSearch: () => Promise<void>;
  clearSearch: () => Promise<void>;
  attachAssets: (assetIds: number[], sourceSummary?: string) => Promise<boolean>;
  detachAsset: (assetId: number) => Promise<boolean>;
  /** scope 批量导入:逐条 POST + 逐行失败回报;成功后重拉计数 */
  importScopeRules: (rules: ScopeRule[]) => Promise<ScopeImportResult>;
  /** 绑定抽屉候选搜索(全局 /assets,不带 task_id) */
  searchCandidates: (dsl: string) => Promise<void>;
  reset: () => void;
}

export const useTaskAssetsStore = create<TaskAssetsState>()((set, get) => {
  const messageOf = (e: unknown): string => (e instanceof ApiError ? e.message : "请求失败");

  /** 手动拼查询串(URLSearchParams 会把空格编成 +,这里统一 %20 语义)。 */
  function enc(value: string | number): string {
    return encodeURIComponent(String(value));
  }

  /** 组装列表查询:task_id 打底,dsl 有值时插在 type 前,末尾 limit/offset。 */
  function listQuery(taskId: string, kind: AssetKind, appliedDsl: string, page: number, pageSize: number): string {
    const parts = [`task_id=${enc(taskId)}`];
    if (appliedDsl) parts.push(`dsl=${enc(appliedDsl)}`);
    parts.push(`type=${enc(kind)}`, `limit=${pageSize}`, `offset=${(page - 1) * pageSize}`);
    return parts.join("&");
  }

  const loadCounts = async (): Promise<void> => {
    const { taskId } = get();
    if (!taskId) return;
    const raw = await api<Record<string, number>>(`/api/assets/counts?task_id=${encodeURIComponent(taskId)}`);
    const counts: AssetCounts = {};
    for (const [key, value] of Object.entries(raw ?? {})) counts[key] = Number(value ?? 0);
    set({ counts });
  };

  /** 请求序号:快速切页签/翻页时丢弃过期响应(对照上游 assetsRequestRef)。 */
  let listRequest = 0;

  const loadList = async (allowClamp = true): Promise<void> => {
    const { taskId, kind, appliedDsl, page, pageSize } = get();
    if (!taskId) return;
    const request = ++listRequest;
    set({ loading: true, error: null });
    try {
      const r = await api<{ count?: number; total?: number; assets?: RawAsset[] }>(
        `/api/assets?${listQuery(taskId, kind, appliedDsl, page, pageSize)}`,
      );
      if (request !== listRequest) return;
      const totalNum = Number(r.total ?? 0);
      // 删除/缩小结果后页码越界 → 回到最后一个有效页再取一次(最多递归一次)
      const maxPage = Math.max(1, Math.ceil(totalNum / pageSize));
      if (allowClamp && totalNum > 0 && page > maxPage) {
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

  const loadIntentAssets = async (): Promise<void> => {
    const { taskId } = get();
    if (!taskId) return;
    set({ intentLoading: true });
    try {
      const r = await api<{ assets?: RawIntentAsset[] }>(
        `/api/tasks/${encodeURIComponent(taskId)}/intent-assets`,
      );
      set({ intentAssets: (r.assets ?? []).map(mapIntentAsset), intentLoading: false });
    } catch {
      // 意图锚点资产是辅助视图,失败静默为空态
      set({ intentAssets: [], intentLoading: false });
    }
  };

  return {
    taskId: null,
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
    intentAssets: [],
    intentLoading: false,
    importing: false,
    importResult: null,
    attachBusy: false,
    attachError: null,
    detachBusyId: null,
    detachError: null,
    candidates: [],
    candidatesLoading: false,
    candidatesError: null,

    open: async (taskId) => {
      set({
        taskId,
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
        intentAssets: [],
        intentLoading: false,
        importing: false,
        importResult: null,
        attachBusy: false,
        attachError: null,
        detachBusyId: null,
        detachError: null,
        candidates: [],
        candidatesLoading: false,
        candidatesError: null,
      });
      await get().refresh();
    },

    refresh: async () => {
      await Promise.all([loadList(), loadCounts().catch(() => undefined), loadIntentAssets()]);
    },

    setKind: async (kind) => {
      if (get().kind === kind) return;
      set({ kind, page: 1, dsl: "", appliedDsl: "", dslError: null, assets: [], total: 0 });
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

    attachAssets: async (assetIds, sourceSummary = "人工加入任务") => {
      const { taskId } = get();
      if (!taskId) return false;
      set({ attachBusy: true, attachError: null });
      try {
        // 空列表交由 server 校验(asset_ids is required),前端不重复设规
        await api(`/api/tasks/${encodeURIComponent(taskId)}/assets`, {
          method: "POST",
          body: JSON.stringify({ asset_ids: assetIds, source_summary: sourceSummary }),
        });
        set({ attachBusy: false });
        await Promise.all([loadList(), loadCounts().catch(() => undefined)]);
        return true;
      } catch (e) {
        set({ attachBusy: false, attachError: messageOf(e) });
        return false;
      }
    },

    detachAsset: async (assetId) => {
      const { taskId } = get();
      if (!taskId) return false;
      set({ detachBusyId: assetId, detachError: null });
      try {
        await api(`/api/tasks/${encodeURIComponent(taskId)}/assets/${assetId}`, { method: "DELETE" });
        set({ detachBusyId: null });
        await Promise.all([loadList(), loadCounts().catch(() => undefined)]);
        return true;
      } catch (e) {
        set({ detachBusyId: null, detachError: messageOf(e) });
        return false;
      }
    },

    importScopeRules: async (rules) => {
      const { taskId } = get();
      if (!taskId || rules.length === 0) return { added: 0, failed: [] };
      set({ importing: true, importResult: null });
      const failed: ScopeLineFailure[] = [];
      let added = 0;
      // server 无逐行回报的批量端点:逐条 POST,单条失败不中断,继续导完再汇总
      for (const [index, rule] of rules.entries()) {
        try {
          await api(`/api/tasks/${encodeURIComponent(taskId)}/scope`, {
            method: "POST",
            body: JSON.stringify({ kind: taskScopeKind(rule), value: rule.value }),
          });
          added++;
        } catch (e) {
          failed.push({ line: index + 1, value: rule.value, reason: messageOf(e) });
        }
      }
      const result: ScopeImportResult = { added, failed };
      set({ importing: false, importResult: result });
      await loadCounts().catch(() => undefined);
      return result;
    },

    searchCandidates: async (dsl) => {
      set({ candidatesLoading: true, candidatesError: null });
      try {
        const applied = dsl.trim();
        const parts: string[] = [];
        if (applied) parts.push(`dsl=${enc(applied)}`);
        parts.push("limit=50", "offset=0");
        const r = await api<{ total?: number; assets?: RawAsset[] }>(`/api/assets?${parts.join("&")}`);
        set({
          candidates: (r.assets ?? []).map(mapAsset),
          candidatesLoading: false,
        });
      } catch (e) {
        set({ candidates: [], candidatesLoading: false, candidatesError: messageOf(e) });
      }
    },

    reset: () =>
      set({
        taskId: null,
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
        intentAssets: [],
        intentLoading: false,
        importing: false,
        importResult: null,
        attachBusy: false,
        attachError: null,
        detachBusyId: null,
        detachError: null,
        candidates: [],
        candidatesLoading: false,
        candidatesError: null,
      }),
  };
});

/** scope 文本解析(供编辑框/抽屉与 T17 资产库共用同一归类行为)。 */
export { parseScopeText };
