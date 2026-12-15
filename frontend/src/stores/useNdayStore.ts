import { create } from 'zustand';
import { api } from '../lib/api';
import type {
  NdayDoc,
  NdayDocSummary,
  NdayExportResult,
  NdayFacets,
  NdayGeneration,
  NdayPoc,
  NdayPocRun,
  NdaySearchParams,
  NdayStatus,
  NdayValidation,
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

  facets: NdayFacets | null;
  facetsLoading: boolean;
  facetsError: string | null;
  loadFacets: () => Promise<void>;
  loadVendorDocs: (category: string, vendor: string) => Promise<NdayDocSummary[]>;

  doc: NdayDoc | null;
  docLoading: boolean;
  docError: string | null;

  pocs: NdayPoc[];
  pocsLoading: boolean;
  pocsError: string | null;
  poc: NdayPoc | null;
  pocLoading: boolean;
  pocSaving: boolean;
  pocDeleting: boolean;
  pocError: string | null;
  validation: NdayValidation | null;
  generation: NdayGeneration | null;
  generationError: string | null;
  generating: boolean;

  runs: NdayPocRun[];
  runsLoading: boolean;
  runsError: string | null;
  running: boolean;
  runResult: NdayPocRun | null;

  savingRoot: boolean;

  loadStatus: () => Promise<void>;
  saveRoot: (root: string) => Promise<boolean>;
  saveSettings: (patch: { root?: string; nuclei_path?: string }) => Promise<boolean>;
  saveNucleiPath: (path: string) => Promise<boolean>;
  exportPocs: (dest: string) => Promise<NdayExportResult | null>;
  reindex: () => Promise<boolean>;
  search: (patch?: Partial<NdaySearchParams>) => Promise<void>;
  loadDoc: (id: number) => Promise<void>;
  closeDoc: () => void;

  loadPocs: (
    docId?: number,
    filters?: { language?: string; category?: string; vendor?: string },
  ) => Promise<void>;
  openPoc: (id: number) => Promise<void>;
  closePoc: () => void;
  savePoc: (id: number, patch: { name?: string; code?: string; status?: string }) => Promise<boolean>;
  deletePoc: (id: number) => Promise<boolean>;
  validatePoc: (id: number) => Promise<NdayValidation | null>;
  generatePoc: (docId: number) => Promise<number | null>;
  loadGeneration: (id: number) => Promise<void>;
  clearGeneration: () => void;
  loadRuns: (pocId: number) => Promise<void>;
  runPoc: (id: number, body: { task_id: number; target: string; timeout_ms?: number }) => Promise<boolean>;

  reset: () => void;
}

function message(e: unknown, fallback: string): string {
  return e instanceof Error && e.message ? e.message : fallback;
}

export const useNdayStore = create<NdayState>()((set, get) => {
  let statusSeq = 0;
  let facetsSeq = 0;
  let searchSeq = 0;
  let docSeq = 0;
  let pocsSeq = 0;
  let pocSeq = 0;
  let generationSeq = 0;
  let runsSeq = 0;

  return {
    status: null,
    statusLoading: false,
    statusError: null,
    params: { ...DEFAULT_PARAMS },
    results: [],
    total: 0,
    searchLoading: false,
    searchError: null,
    facets: null,
    facetsLoading: false,
    facetsError: null,
    doc: null,
    docLoading: false,
    docError: null,
    pocs: [],
    pocsLoading: false,
    pocsError: null,
    poc: null,
    pocLoading: false,
    pocSaving: false,
    pocDeleting: false,
    pocError: null,
    validation: null,
    generation: null,
    generationError: null,
    generating: false,
    runs: [],
    runsLoading: false,
    runsError: null,
    running: false,
    runResult: null,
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

    loadFacets: async () => {
      const request = ++facetsSeq;
      set({ facetsLoading: true, facetsError: null });
      try {
        const facets = await api<NdayFacets>('/api/nday/facets');
        if (request !== facetsSeq) return;
        set({ facets, facetsLoading: false });
      } catch (e) {
        if (request !== facetsSeq) return;
        set({ facetsLoading: false, facetsError: message(e, 'Nday 分类加载失败') });
      }
    },

    loadVendorDocs: async (category, vendor) => {
      const query = new URLSearchParams({ page: '1', page_size: '100' });
      if (category) query.set('category', category);
      if (vendor) query.set('vendor', vendor);
      const result = await api<{ items?: NdayDocSummary[] }>(
        `/api/nday/search?${query.toString()}`,
      );
      return result.items ?? [];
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

    saveSettings: async (patch) => {
      set({ savingRoot: true, statusError: null });
      try {
        const status = await api<NdayStatus>('/api/nday/settings', {
          method: 'PUT',
          body: JSON.stringify(patch),
        });
        set({ status, savingRoot: false });
        return true;
      } catch (e) {
        set({ savingRoot: false, statusError: message(e, '保存设置失败') });
        return false;
      }
    },

    saveNucleiPath: async (path) => get().saveSettings({ nuclei_path: path }),

    exportPocs: async (dest) => {
      try {
        const result = await api<NdayExportResult>('/api/nday/pocs/export', {
          method: 'POST',
          body: JSON.stringify({ dest }),
        });
        set({ pocsError: null });
        return result;
      } catch (e) {
        set({ pocsError: message(e, '导出 POC 失败') });
        return null;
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
        set((state) => ({
          doc,
          docLoading: false,
          // 保留本页刚拿到的生成状态，避免刷新同文档时把链接清空。
          generation:
            doc.latest_generation !== undefined
              ? doc.latest_generation
              : state.generation?.doc_id === doc.id
                ? state.generation
                : null,
          generationError: null,
        }));
      } catch (e) {
        if (request !== docSeq) return;
        set({ doc: null, docLoading: false, docError: message(e, '文档加载失败') });
      }
    },

    closeDoc: () => {
      docSeq++;
      set({ doc: null, docLoading: false, docError: null });
    },

    loadPocs: async (docId, filters) => {
      const request = ++pocsSeq;
      set({ pocsLoading: true, pocsError: null });
      const query = new URLSearchParams({ page: '1', page_size: '50' });
      if (docId) query.set('doc_id', String(docId));
      if (filters?.language) query.set('language', filters.language);
      if (filters?.category) query.set('category', filters.category);
      if (filters?.vendor) query.set('vendor', filters.vendor);
      try {
        const result = await api<{ items?: NdayPoc[] }>(`/api/nday/pocs?${query.toString()}`);
        if (request !== pocsSeq) return;
        set({ pocs: result.items ?? [], pocsLoading: false });
      } catch (e) {
        if (request !== pocsSeq) return;
        set({ pocs: [], pocsLoading: false, pocsError: message(e, 'POC 列表加载失败') });
      }
    },

    openPoc: async (id) => {
      const request = ++pocSeq;
      set({ pocLoading: true, pocError: null, validation: null });
      try {
        const poc = await api<NdayPoc>(`/api/nday/pocs/${id}`);
        if (request !== pocSeq) return;
        let validation: NdayValidation | null = null;
        try {
          validation = poc.validation ? (JSON.parse(poc.validation) as NdayValidation) : null;
        } catch {
          validation = null;
        }
        set({ poc, pocLoading: false, validation });
        void get().loadRuns(id);
      } catch (e) {
        if (request !== pocSeq) return;
        set({ poc: null, pocLoading: false, pocError: message(e, 'POC 加载失败') });
      }
    },

    closePoc: () => {
      pocSeq++;
      set({ poc: null, pocLoading: false, pocError: null, validation: null });
    },

    savePoc: async (id, patch) => {
      set({ pocSaving: true, pocError: null });
      try {
        const poc = await api<NdayPoc>(`/api/nday/pocs/${id}`, {
          method: 'PUT',
          body: JSON.stringify(patch),
        });
        let validation: NdayValidation | null = null;
        try {
          validation = poc.validation ? (JSON.parse(poc.validation) as NdayValidation) : null;
        } catch {
          validation = null;
        }
        set((state) => ({
          poc,
          validation,
          pocSaving: false,
          pocs: state.pocs.map((p) => (p.id === poc.id ? { ...p, ...poc, code: undefined } : p)),
        }));
        return true;
      } catch (e) {
        set({ pocSaving: false, pocError: message(e, 'POC 保存失败') });
        return false;
      }
    },

    deletePoc: async (id) => {
      const target = get().poc;
      set({ pocDeleting: true, pocError: null });
      try {
        await api<void>(`/api/nday/pocs/${id}`, { method: 'DELETE' });
        set((state) => ({
          pocDeleting: false,
          pocs: state.pocs.filter((p) => p.id !== id),
          poc: state.poc?.id === id ? null : state.poc,
          validation: state.poc?.id === id ? null : state.validation,
        }));
        const openDoc = get().doc;
        if (openDoc && target?.doc_id === openDoc.id) {
          set((state) => ({
            results: state.results.map((d) =>
              d.id === openDoc.id ? { ...d, poc_count: Math.max(0, (d.poc_count ?? 0) - 1) } : d,
            ),
          }));
          void get().loadDoc(openDoc.id);
        }
        return true;
      } catch (e) {
        set({ pocDeleting: false, pocError: message(e, 'POC 删除失败') });
        return false;
      }
    },

    validatePoc: async (id) => {
      try {
        const validation = await api<NdayValidation>(`/api/nday/pocs/${id}/validate`, { method: 'POST' });
        set({ validation });
        return validation;
      } catch (e) {
        set({ pocError: message(e, 'POC 校验失败') });
        return null;
      }
    },

    generatePoc: async (docId) => {
      generationSeq++;
      set({ generating: true, generationError: null, generation: null });
      try {
        const result = await api<{ generation_id?: number }>(
          `/api/nday/docs/${docId}/generate-poc`,
          { method: 'POST' },
        );
        const id = result.generation_id ?? 0;
        if (!id) throw new Error('后端未返回 generation_id');
        set({
          generating: false,
          generation: { id, doc_id: docId, status: 'queued', missing: '', reason: '', created_at: '' },
        });
        return id;
      } catch (e) {
        set({ generating: false, generationError: message(e, 'AI 生成 POC 失败') });
        return null;
      }
    },

    loadGeneration: async (id) => {
      const request = ++generationSeq;
      try {
        const generation = await api<NdayGeneration>(`/api/nday/generations/${id}`);
        if (request !== generationSeq) return;
        set({ generation });
      } catch (e) {
        if (request !== generationSeq) return;
        set({ generationError: message(e, '生成状态加载失败') });
      }
    },

    clearGeneration: () => {
      generationSeq++;
      set({ generation: null, generationError: null, generating: false });
    },

    loadRuns: async (pocId) => {
      const request = ++runsSeq;
      set({ runsLoading: true, runsError: null });
      try {
        const result = await api<{ items?: NdayPocRun[] }>(
          `/api/nday/runs?poc_id=${pocId}&page=1&page_size=20`,
        );
        if (request !== runsSeq) return;
        set({ runs: result.items ?? [], runsLoading: false });
      } catch (e) {
        if (request !== runsSeq) return;
        set({ runs: [], runsLoading: false, runsError: message(e, '运行历史加载失败') });
      }
    },

    runPoc: async (id, body) => {
      set({ running: true, runsError: null, runResult: null });
      try {
        const result = await api<NdayPocRun>(`/api/nday/pocs/${id}/run`, {
          method: 'POST',
          body: JSON.stringify(body),
        });
        set({ running: false, runResult: result });
        await get().loadRuns(id);
        await get().loadPocs();
        return true;
      } catch (e) {
        set({ running: false, runsError: message(e, 'POC 运行失败') });
        return false;
      }
    },

    reset: () => {
      statusSeq++;
      facetsSeq++;
      searchSeq++;
      docSeq++;
      pocsSeq++;
      pocSeq++;
      generationSeq++;
      runsSeq++;
      set({
        status: null,
        statusLoading: false,
        statusError: null,
        params: { ...DEFAULT_PARAMS },
        results: [],
        total: 0,
        searchLoading: false,
        searchError: null,
        facets: null,
        facetsLoading: false,
        facetsError: null,
        doc: null,
        docLoading: false,
        docError: null,
        pocs: [],
        pocsLoading: false,
        pocsError: null,
        poc: null,
        pocLoading: false,
        pocSaving: false,
        pocDeleting: false,
        pocError: null,
        validation: null,
        generation: null,
        generationError: null,
        generating: false,
        runs: [],
        runsLoading: false,
        runsError: null,
        running: false,
        runResult: null,
        savingRoot: false,
      });
    },
  };
});
