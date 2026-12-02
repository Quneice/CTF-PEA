import { create } from 'zustand';
import { api } from '../lib/api';
import type { ReconRecord, ReconTarget } from '../lib/reconTypes';

function errorMessage(error: unknown, fallback: string): string {
  return error instanceof Error && error.message ? error.message : fallback;
}

interface ReconState {
  targets: ReconTarget[];
  records: ReconRecord[];
  loading: boolean;
  error: string | null;

  loadTargets: () => Promise<void>;
  /** 拉取某目标(可空=不过滤)的归一化记录。 */
  loadRecords: (target?: string) => Promise<void>;
  /** 删除一条记录(job_id)并刷新目标列表与当前记录列表。 */
  remove: (jobId: string) => Promise<void>;
  reset: () => void;
}

// 最近一次 loadRecords 的过滤目标,remove 后按它刷新记录列表(模块级,store 单例)。
let lastTarget: string | undefined;

export const useReconStore = create<ReconState>()((set, get) => ({
  targets: [],
  records: [],
  loading: false,
  error: null,

  loadTargets: async () => {
    try {
      const result = await api<{ targets?: ReconTarget[] }>('/api/recon/targets');
      set({ targets: result.targets ?? [], error: null });
    } catch (error) {
      set({ error: errorMessage(error, '目标列表加载失败') });
    }
  },

  loadRecords: async (target) => {
    lastTarget = target;
    set({ loading: true });
    try {
      const query = target ? `?target=${encodeURIComponent(target)}` : '';
      const result = await api<{ records?: ReconRecord[] }>(`/api/recon/records${query}`);
      set({ records: result.records ?? [], loading: false, error: null });
    } catch (error) {
      set({ loading: false, error: errorMessage(error, '情报记录加载失败') });
    }
  },

  remove: async (jobId) => {
    try {
      await api(`/api/recon/records/${encodeURIComponent(jobId)}`, { method: 'DELETE' });
      await Promise.all([get().loadTargets(), get().loadRecords(lastTarget)]);
      set({ error: null });
    } catch (error) {
      set({ error: errorMessage(error, '删除失败') });
    }
  },

  reset: () => {
    lastTarget = undefined;
    set({ targets: [], records: [], loading: false, error: null });
  },
}));
