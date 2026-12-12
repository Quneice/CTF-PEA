import { create } from "zustand";
import {
  importAssets,
  listImportBatches,
  parseImportFile,
  rollbackImportBatch,
  searchEngineAssets,
  type ImportBatchRaw,
} from "../lib/api";
import type { DetectedFormat, EngineRecord, ImportBatch } from "../lib/types";

// 资产导入状态机(设计 §11):引擎查询 / 文件解析 → 预览勾选 → 入库 → 批次历史回滚。
// 预览与解析结果分字段存放(search 走 records,parse 走 parsedRecords;import 时按
// 活跃 tab 取),避免两种来源互相覆盖。

export const IMPORT_ENGINES = [
  { value: "fofa", label: "FOFA", syntaxUrl: "https://en.fofa.info/api" },
  { value: "hunter", label: "Hunter 鹰图", syntaxUrl: "https://hunter.qianxin.com/home/helpCenter?r=5-1-1" },
  { value: "quake", label: "360 Quake", syntaxUrl: "https://quake.360.net/quake/#/help" },
  { value: "shodan", label: "Shodan", syntaxUrl: "https://developers.shodan.io/" },
] as const;

export interface ImportCommitSummary {
  batchKey: string;
  imported: number;
  updated: number;
  failed: number;
}

/** 文件导入 10 万条:前端分块上传,单请求 2000 条与服务端 assetImportTxChunk 对齐量级。 */
const IMPORT_COMMIT_CHUNK = 2000;

interface AssetImportState {
  /** 引擎 tab 状态 */
  engine: string;
  query: string;
  simpleTarget: string;
  proxy: string;
  searching: boolean;
  searchError: string | null;
  records: EngineRecord[];
  total: number;
  truncated: boolean;
  /** 勾选中的预览记录 id(按 records 数组序号生成 engine:<i>) */
  selectedIds: string[];
  /** 文件 tab 状态 */
  parsing: boolean;
  parseError: string | null;
  parsedRecords: EngineRecord[];
  detectedFormat: DetectedFormat | null;
  parseFileName: string;
  /** 导入 */
  importing: boolean;
  importError: string | null;
  lastCommit: ImportCommitSummary | null;
  /** 分块上传进度(导入中非空;结束/失败置 null) */
  importProgress: { done: number; total: number } | null;
  /** 显式目标公司(null = 按范围规则自动归属) */
  companyId: number | null;
  /** 批次历史 */
  batches: ImportBatch[];
  batchesLoading: boolean;
  rollbackBusyKey: string | null;

  setEngine: (engine: string) => void;
  setQuery: (query: string) => void;
  setSimpleTarget: (target: string) => void;
  setProxy: (proxy: string) => void;
  setCompanyId: (companyId: number | null) => void;
  /** 引擎查询:simpleTarget 有值走简单模式,否则透传 query */
  search: () => Promise<void>;
  toggleSelect: (id: string) => void;
  selectAll: (sourceTab?: "engine" | "file") => void;
  clearSelection: () => void;
  /** format:自动识别失败时用户手选的引擎/容器兜底 */
  parse: (file: File, format?: { engine_format?: string; container?: string }) => Promise<void>;
  /** 入库当前 tab 的勾选记录(engine tab 用 search 记录,file tab 用解析记录) */
  importSelected: (sourceTab?: "engine" | "file") => Promise<ImportCommitSummary | null>;
  loadBatches: () => Promise<void>;
  rollback: (batchKey: string) => Promise<{ deleted: number; skipped: number } | null>;
  reset: () => void;
}

function messageOf(e: unknown): string {
  return e instanceof Error ? e.message : "请求失败";
}

export const useAssetImportStore = create<AssetImportState>()((set, get) => ({
  engine: "fofa",
  query: "",
  simpleTarget: "",
  proxy: "",
  searching: false,
  searchError: null,
  records: [],
  total: 0,
  truncated: false,
  selectedIds: [],
  parsing: false,
  parseError: null,
  parsedRecords: [],
  detectedFormat: null,
  parseFileName: "",
  importing: false,
  importError: null,
  lastCommit: null,
  importProgress: null,
  companyId: null,
  batches: [],
  batchesLoading: false,
  rollbackBusyKey: null,

  setEngine: (engine) => set({ engine, records: [], selectedIds: [], total: 0, truncated: false, searchError: null }),
  setQuery: (query) => set({ query }),
  setSimpleTarget: (simpleTarget) => set({ simpleTarget }),
  setProxy: (proxy) => set({ proxy }),
  setCompanyId: (companyId) => set({ companyId }),

  search: async () => {
    const { engine, query, simpleTarget, proxy } = get();
    set({ searching: true, searchError: null, records: [], selectedIds: [], total: 0 });
    try {
      const res = await searchEngineAssets(engine, {
        query: query || undefined,
        simple_target: simpleTarget || undefined,
        page: 1,
        size: 100,
        proxy: proxy || undefined,
      });
      const records = res.records ?? [];
      // 预览记录带稳定序号 id(engine:<i>)供勾选
      set({
        records,
        total: Number(res.total ?? 0),
        truncated: Boolean(res.truncated),
        searching: false,
        selectedIds: [],
        parsedRecords: [], // 互斥清池:查询结果与解析结果不共存(终审 Important#4)
        detectedFormat: null,
        parseFileName: "",
      });
    } catch (e) {
      set({ searching: false, searchError: messageOf(e) });
    }
  },

  toggleSelect: (id) => {
    const cur = get().selectedIds;
    set({ selectedIds: cur.includes(id) ? cur.filter((x) => x !== id) : [...cur, id] });
  },
  selectAll: (sourceTab = "engine") => {
    // 按来源 tab 取池,与预览表展示一致(终审 Important#4:两池共存时不得串台)
    const pool = sourceTab === "file" ? get().parsedRecords : get().records;
    set({ selectedIds: pool.map((_, i) => `engine:${i}`) });
  },
  clearSelection: () => set({ selectedIds: [] }),

  parse: async (file, format?: { engine_format?: string; container?: string }) => {
    set({
      parsing: true, parseError: null, parsedRecords: [], detectedFormat: null,
      selectedIds: [], parseFileName: file.name,
      records: [], total: 0, truncated: false, // 互斥清池
    });
    try {
      const res = await parseImportFile(file, format);
      set({
        parsedRecords: res.records ?? [],
        detectedFormat: res.detected_format ?? null,
        truncated: Boolean(res.truncated), // 终审 Important#6:解析裁剪如实上报
        parsing: false,
      });
    } catch (e) {
      set({ parsing: false, parseError: messageOf(e) });
    }
  },

  importSelected: async (sourceTab = "engine") => {
    const { records, parsedRecords, selectedIds, engine, query, parseFileName, companyId } = get();
    const pool = sourceTab === "file" ? parsedRecords : records;
    // 10 万级勾选:Set 成员判定(数组 includes 是 O(n²))
    const sel = new Set(selectedIds);
    const selected = pool.filter((_, i) => sel.has(`engine:${i}`));
    if (selected.length === 0) {
      set({ importError: "请先勾选要导入的记录" });
      return null;
    }
    set({ importing: true, importError: null, importProgress: { done: 0, total: selected.length } });
    // batchKey 提到 try 外:catch 的失败提示要引用它(前 N 条已入库,批次 X)
    let batchKey = "";
    try {
      let imported = 0;
      let updated = 0;
      let failed = 0;
      const source =
        sourceTab === "file"
          ? { type: "file", engine: get().detectedFormat?.engine, file_name: parseFileName }
          : { type: "engine", engine, query: query || undefined };
      for (let start = 0; start < selected.length; start += IMPORT_COMMIT_CHUNK) {
        const chunk = selected.slice(start, start + IMPORT_COMMIT_CHUNK);
        const res = await importAssets({
          records: chunk,
          source,
          ...(companyId != null ? { company_id: companyId } : {}),
          // 首块由服务端建批次;后续块并入同一批次(历史/回滚粒度不变)
          ...(batchKey ? { batch_key: batchKey } : {}),
        });
        batchKey = res.batch_key || batchKey;
        imported += Number(res.imported ?? 0);
        updated += Number(res.updated ?? 0);
        failed += Number(res.failed ?? 0);
        set({ importProgress: { done: Math.min(start + IMPORT_COMMIT_CHUNK, selected.length), total: selected.length } });
      }
      const summary: ImportCommitSummary = { batchKey, imported, updated, failed };
      set({ importing: false, lastCommit: summary, selectedIds: [], importProgress: null });
      return summary;
    } catch (e) {
      // 分块中途失败:前面若干块已入库(upsert 幂等,重试只会计 updated),
      // 文案带进度与批次 key,引导去导入历史查看/回滚,而非以为什么都没发生
      const done = get().importProgress?.done ?? 0;
      const hint =
        done > 0 && batchKey
          ? `${messageOf(e)}(前 ${done} 条已入库,批次 ${batchKey},可在导入历史回滚)`
          : messageOf(e);
      set({ importing: false, importError: hint, importProgress: null });
      return null;
    }
  },

  loadBatches: async () => {
    set({ batchesLoading: true });
    try {
      const rows = await listImportBatches();
      const batches: ImportBatch[] = (rows ?? []).map((r) => ({
        id: Number(r.id ?? 0),
        batchKey: r.batch_key ?? "",
        name: r.name ?? "",
        sourceType: r.source_type ?? "",
        engine: r.engine || undefined,
        query: r.query || undefined,
        fileName: r.file_name || undefined,
        totalFetched: Number(r.total_fetched ?? 0),
        imported: Number(r.imported ?? 0),
        updated: Number(r.updated ?? 0),
        failed: Number(r.failed ?? 0),
        createdAt: r.created_at ?? "",
      }));
      set({ batches, batchesLoading: false });
    } catch (e) {
      set({ batchesLoading: false, importError: messageOf(e) });
    }
  },

  rollback: async (batchKey) => {
    set({ rollbackBusyKey: batchKey });
    try {
      const res = await rollbackImportBatch(batchKey);
      set({ rollbackBusyKey: null });
      await get().loadBatches();
      return { deleted: Number(res.deleted ?? 0), skipped: Number(res.skipped ?? 0) };
    } catch (e) {
      set({ rollbackBusyKey: null, importError: messageOf(e) });
      return null;
    }
  },

  reset: () =>
    set({
      engine: "fofa",
      query: "",
      simpleTarget: "",
      proxy: "",
      searching: false,
      searchError: null,
      records: [],
      total: 0,
      truncated: false,
      selectedIds: [],
      parsing: false,
      parseError: null,
      parsedRecords: [],
      detectedFormat: null,
      parseFileName: "",
      importing: false,
      importError: null,
      lastCommit: null,
      importProgress: null,
      companyId: null,
      rollbackBusyKey: null,
    }),
}));

// re-export 供类型消费方使用
export type { ImportBatchRaw };
