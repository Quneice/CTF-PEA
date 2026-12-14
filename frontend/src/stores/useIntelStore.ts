// stores/useIntelStore.ts — 敏感信息中心（/intel）。
// server 契约(server/intel_api.go):
// - GET   /api/intel-items?company_id&task_id&asset_id&intel_type&status&q&limit&offset
//         → {items,total,counts}
// - PATCH /api/intel-items/{id} body {status} → {ok:true}
// - GET/PUT /api/intel-scan/state、POST /api/intel-scan/rescan
import { create } from "zustand";
import {
  ApiError,
  getIntelScanState,
  listIntelItems,
  rescanIntel,
  setIntelScanEnabled,
  updateIntelItemStatus,
} from "../lib/api";
import type { RawAssetIntelItem } from "../lib/assetMappers";
import { mapIntelRow } from "../lib/intelTypes";
import type { AssetIntelItem } from "../lib/types";
import { useToastStore } from "./useToastStore";

export const INTEL_PAGE_SIZE = 25;

interface IntelState {
  items: AssetIntelItem[];
  counts: Record<string, number>;
  total: number;
  loading: boolean;
  error: string | null;
  typeFilter: string;
  statusFilter: string;
  query: string;
  page: number;
  pageSize: number;
  scopeTaskId?: number;
  scopeAssetId?: number;
  scanEnabled: boolean;
  scanCursor: number;
  scanBusy: boolean;

  load: () => Promise<void>;
  setTypeFilter: (value: string) => void;
  setStatusFilter: (value: string) => void;
  setQuery: (value: string) => void;
  setPage: (page: number) => void;
  setScope: (taskId?: number, assetId?: number) => void;
  updateStatus: (id: number, status: string) => Promise<boolean>;
  loadScanState: () => Promise<void>;
  toggleScan: () => Promise<void>;
  rescan: () => Promise<void>;
  reset: () => void;
}

function messageOf(err: unknown, fallback: string): string {
  return err instanceof ApiError || err instanceof Error ? err.message : fallback;
}

function toast(message: string, kind: "info" | "error" = "error") {
  if (typeof window !== "undefined") useToastStore.getState().push(message, kind);
}

// 递增请求序号：筛选/轮询并发时丢弃过期响应，避免旧结果覆盖新筛选。
let loadSeq = 0;

const initial = {
  items: [] as AssetIntelItem[],
  counts: {} as Record<string, number>,
  total: 0,
  loading: false,
  error: null as string | null,
  typeFilter: "",
  statusFilter: "",
  query: "",
  page: 1,
  pageSize: INTEL_PAGE_SIZE,
  scopeTaskId: undefined as number | undefined,
  scopeAssetId: undefined as number | undefined,
  scanEnabled: true,
  scanCursor: 0,
  scanBusy: false,
};

export const useIntelStore = create<IntelState>()((set, get) => ({
  ...initial,

  load: async () => {
    const seq = ++loadSeq;
    const { typeFilter, statusFilter, query, page, pageSize, scopeTaskId, scopeAssetId } = get();
    set({ loading: true, error: null });
    try {
      const res = await listIntelItems({
        intel_type: typeFilter || undefined,
        status: statusFilter || undefined,
        q: query || undefined,
        task_id: scopeTaskId,
        asset_id: scopeAssetId,
        limit: pageSize,
        offset: (page - 1) * pageSize,
      });
      if (seq !== loadSeq) return; // 已有更新的筛选请求
      const items = ((res.items ?? []) as RawAssetIntelItem[]).map(mapIntelRow);
      const total = res.total ?? 0;
      const pages = Math.max(1, Math.ceil(total / pageSize));
      if (items.length === 0 && total > 0 && page > pages) {
        set({ page: pages });
        void get().load();
        return;
      }
      set({ items, counts: res.counts ?? {}, total, loading: false });
    } catch (err) {
      if (seq !== loadSeq) return;
      const message = messageOf(err, "加载敏感信息失败");
      toast(message);
      set({ items: [], counts: {}, total: 0, loading: false, error: message });
    }
  },

  setTypeFilter: (value) => {
    set({ typeFilter: value, page: 1 });
    void get().load();
  },
  setStatusFilter: (value) => {
    set({ statusFilter: value, page: 1 });
    void get().load();
  },
  setQuery: (value) => {
    set({ query: value, page: 1 });
    void get().load();
  },
  setPage: (page) => {
    set({ page: Math.max(1, page) });
    void get().load();
  },
  setScope: (taskId, assetId) => {
    set({ scopeTaskId: taskId, scopeAssetId: assetId, page: 1 });
    void get().load();
  },

  updateStatus: async (id, status) => {
    try {
      await updateIntelItemStatus(id, status);
      await get().load();
      return true;
    } catch (err) {
      toast(messageOf(err, "更新状态失败"));
      return false;
    }
  },

  loadScanState: async () => {
    try {
      const state = await getIntelScanState();
      set({ scanEnabled: state.enabled, scanCursor: state.cursor });
    } catch {
      // 扫描状态失败不影响列表展示
    }
  },

  toggleScan: async () => {
    const next = !get().scanEnabled;
    try {
      await setIntelScanEnabled(next);
      set({ scanEnabled: next });
      toast(next ? "已开启流量自动扫描" : "已关闭流量自动扫描", "info");
    } catch (err) {
      toast(messageOf(err, "切换自动扫描失败"));
    }
  },

  rescan: async () => {
    set({ scanBusy: true });
    try {
      await rescanIntel();
      toast("已开始回扫历史流量，稍后刷新查看", "info");
      window.setTimeout(() => {
        void get().load();
        void get().loadScanState();
      }, 1500);
    } catch (err) {
      toast(messageOf(err, "回扫失败"));
    } finally {
      set({ scanBusy: false });
    }
  },

  reset: () => {
    loadSeq++;
    set({ ...initial });
  },
}));
