import { create } from 'zustand';
import { api } from '../lib/api';
import type {
  NdayDoc,
  NdayDocSummary,
  NdaySearchParams,
  NdayStatus,
} from '../lib/ndayTypes';

const DEFAULT_PARAMS: NdaySearchParams = {
  q: '',
  category: '',
  vendor: '',
  source: '',
  cve: '',
  tag: '',
  page: 1,
  page_size: 20,
};

interface NdayState {
  status: NdayStatus | null;
  statusLoading: boolean;
  statusError: string | null;

  params: NdaySearchParams;
  results: NdayDocSummary[];
  total: number;
  searchLoading: boolean;
  searchError: string | null;

  doc: NdayDoc | null;
  docLoading: boolean;
  docError: string | null;

  savingRoot: boolean;

  loadStatus: () => Promise<void>;
  saveRoot: (root: string) => Promise<boolean>;
  reindex: () => Promise<boolean>;
  search: (patch?: Partial<NdaySearchParams>) => Promise<void>;
  loadDoc: (id: number) => Promise<void>;
  closeDoc: () => void;
  reset: () => void;
}

function message(e: unknown, fallback: string): string {
  return e instanceof Error && e.message ? e.message : fallback;
}

export const useNdayStore = create<NdayState>()((set, get) => {
  let statusSeq = 0;
  let searchSeq = 0;
  let docSeq = 0;

  return {
    status: null,
    statusLoading: false,
    statusError: null,
    params: { ...DEFAULT_PARAMS },
    results: [],
    total: 0,
    searchLoading: false,
    searchError: null,
    doc: null,
    docLoading: false,
    docError: null,
    savingRoot: false,

    loadStatus: async () => {
      const request = ++statusSeq;
      set({ statusLoading: true, statusError: null });
      try {
        const status = await api<NdayStatus>('/api/nday/status');
        if (request !== statusSeq) return;
        set({ status, statusLoading: false });
      } catch (e) {
        if (request !== statusSeq) return;
        set({ statusLoading: false, statusError: message(e, 'Nday 状态加载失败') });
      }
    },

    saveRoot: async (root) => {
      set({ savingRoot: true, statusError: null });
      try {
        const status = await api<NdayStatus>('/api/nday/settings', {
          method: 'PUT',
          body: JSON.stringify({ root }),
        });
        set({ status, savingRoot: false });
        return true;
      } catch (e) {
        set({ savingRoot: false, statusError: message(e, '保存根目录失败') });
        return false;
      }
    },

    reindex: async () => {
      try {
        await api('/api/nday/reindex', { method: 'POST' });
        await get().loadStatus();
        return true;
      } catch (e) {
        set({ statusError: message(e, '重建索引失败') });
        return false;
      }
    },

    search: async (patch) => {
      const params = { ...get().params, ...(patch ?? {}) };
      set({ params, searchLoading: true, searchError: null });
      const query = new URLSearchParams();
      for (const [key, value] of Object.entries(params)) {
        if (value !== '' && value != null) query.set(key, String(value));
      }
      const request = ++searchSeq;
      try {
        const result = await api<{ total: number; items?: NdayDocSummary[] }>(
          `/api/nday/search?${query.toString()}`,
        );
        if (request !== searchSeq) return;
        set({
          results: result.items ?? [],
          total: result.total ?? 0,
          searchLoading: false,
        });
      } catch (e) {
        if (request !== searchSeq) return;
        set({
          results: [],
          total: 0,
          searchLoading: false,
          searchError: message(e, 'Nday 搜索失败'),
        });
      }
    },

    loadDoc: async (id) => {
      const request = ++docSeq;
      set({ docLoading: true, docError: null });
      try {
        const doc = await api<NdayDoc>(`/api/nday/docs/${id}`);
        if (request !== docSeq) return;
        set({ doc, docLoading: false });
      } catch (e) {
        if (request !== docSeq) return;
        set({ doc: null, docLoading: false, docError: message(e, '文档加载失败') });
      }
    },

    closeDoc: () => {
      docSeq++;
      set({ doc: null, docLoading: false, docError: null });
    },

    reset: () => {
      statusSeq++;
      searchSeq++;
      docSeq++;
      set({
        status: null,
        statusLoading: false,
        statusError: null,
        params: { ...DEFAULT_PARAMS },
        results: [],
        total: 0,
        searchLoading: false,
        searchError: null,
        doc: null,
        docLoading: false,
        docError: null,
        savingRoot: false,
      });
    },
  };
});
