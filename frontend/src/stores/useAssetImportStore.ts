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
  /** 批次历史 */
  batches: ImportBatch[];
  batchesLoading: boolean;
  rollbackBusyKey: string | null;

  setEngine: (engine: string) => void;
  setQuery: (query: string) => void;
  setSimpleTarget: (target: string) => void;
  setProxy: (proxy: string) => void;
  /** 引擎查询:simpleTarget 有值走简单模式,否则透传 query */
  search: () => Promise<void>;
  toggleSelect: (id: string) => void;
  selectAll: () => void;
  clearSelection: () => void;
  parse: (file: File) => Promise<void>;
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
  batches: [],
  batchesLoading: false,
  rollbackBusyKey: null,

  setEngine: (engine) => set({ engine, records: [], selectedIds: [], total: 0, truncated: false, searchError: null }),
  setQuery: (query) => set({ query }),
  setSimpleTarget: (simpleTarget) => set({ simpleTarget }),
  setProxy: (proxy) => set({ proxy }),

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
      });
    } catch (e) {
      set({ searching: false, searchError: messageOf(e) });
    }
  },

  toggleSelect: (id) => {
    const cur = get().selectedIds;
    set({ selectedIds: cur.includes(id) ? cur.filter((x) => x !== id) : [...cur, id] });
  },
  selectAll: () => {
    const { records, parsedRecords } = get();
    const pool = records.length > 0 ? records : parsedRecords;
    set({ selectedIds: pool.map((_, i) => `engine:${i}`) });
  },
  clearSelection: () => set({ selectedIds: [] }),

  parse: async (file) => {
    set({ parsing: true, parseError: null, parsedRecords: [], detectedFormat: null, selectedIds: [], parseFileName: file.name });
    try {
      const res = await parseImportFile(file);
      set({
        parsedRecords: res.records ?? [],
        detectedFormat: res.detected_format ?? null,
        parsing: false,
      });
    } catch (e) {
      set({ parsing: false, parseError: messageOf(e) });
    }
  },

  importSelected: async (sourceTab = "engine") => {
    const { records, parsedRecords, selectedIds, engine, query, parseFileName } = get();
    const pool = sourceTab === "file" ? parsedRecords : records;
    const selected = pool.filter((_, i) => selectedIds.includes(`engine:${i}`));
    if (selected.length === 0) {
      set({ importError: "请先勾选要导入的记录" });
      return null;
    }
    set({ importing: true, importError: null });
    try {
      const res = await importAssets({
        records: selected,
        source:
          sourceTab === "file"
            ? { type: "file", engine: get().detectedFormat?.engine, file_name: parseFileName }
            : { type: "engine", engine, query: query || undefined },
      });
      const summary: ImportCommitSummary = {
        batchKey: res.batch_key,
        imported: Number(res.imported ?? 0),
        updated: Number(res.updated ?? 0),
        failed: Number(res.failed ?? 0),
      };
      set({ importing: false, lastCommit: summary, selectedIds: [] });
      return summary;
    } catch (e) {
      set({ importing: false, importError: messageOf(e) });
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
      rollbackBusyKey: null,
    }),
}));

// re-export 供类型消费方使用
export type { ImportBatchRaw };
