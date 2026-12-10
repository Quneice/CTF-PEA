// stores/useRetestsStore.tsx — 漏洞复测记录(单个漏洞 + 全局进行中)。
// GET  /api/exploration/findings/{id}/retests   → {retests:[FindingRetest]}  单漏洞历史
// GET  /api/exploration/findings/retests/active → {retests:[ActiveFindingRetest]} 全局 pending/running(列表角标轮询)
// POST /api/exploration/findings/{id}/retests {notes} → {retest, created} 发起复测
// store 被任务详情 retests tab 与全局 findings 页(Task 13)共用。
import { create } from "zustand";
import { ApiError, api } from "../lib/api";

export interface FindingRetest {
  id: string;
  findingId: string;
  conversationId: number | null;
  status: string; // pending | running | completed | failed | stopped
  verdict: string; // reproduced | fixed | inconclusive(completed 时才有)
  notes: string;
  summary: string;
  evidence: string;
  error: string;
  createdAt: string;
  startedAt?: string | null;
  finishedAt?: string | null;
}

/** 进行中的复测(findings 列表角标用的小载荷)。 */
export interface ActiveRetest {
  id: string;
  findingId: string;
  conversationId: number;
  status: string;
}

interface RawRetest {
  id?: number | string;
  finding_id?: number | string;
  conversation_id?: number | null;
  status?: string;
  verdict?: string;
  notes?: string;
  summary?: string;
  evidence?: string;
  error?: string;
  created_at?: string;
  started_at?: string | null;
  finished_at?: string | null;
}

function mapRetest(r: RawRetest): FindingRetest {
  return {
    id: String(r.id ?? ""),
    findingId: String(r.finding_id ?? ""),
    conversationId: typeof r.conversation_id === "number" ? r.conversation_id : null,
    status: r.status ?? "pending",
    verdict: r.verdict ?? "",
    notes: r.notes ?? "",
    summary: r.summary ?? "",
    evidence: r.evidence ?? "",
    error: r.error ?? "",
    createdAt: r.created_at ?? "",
    startedAt: r.started_at ?? null,
    finishedAt: r.finished_at ?? null,
  };
}

interface RetestsState {
  /** 当前 items 对应的 findingId(load 后回填) */
  itemsFindingId: string | null;
  items: FindingRetest[];
  itemsLoading: boolean;
  itemsError: string | null;
  /** 全局进行中的复测(pending/running) */
  active: ActiveRetest[];
  starting: boolean;
  startError: string | null;
  load: (findingId: string) => Promise<void>;
  loadActive: () => Promise<void>;
  /** 发起复测;成功返回 {created}(true=新建,false=复用进行中的),失败返回 null */
  start: (findingId: string, notes: string) => Promise<boolean | null>;
  reset: () => void;
}

export const useRetestsStore = create<RetestsState>()((set, get) => ({
  itemsFindingId: null,
  items: [],
  itemsLoading: false,
  itemsError: null,
  active: [],
  starting: false,
  startError: null,

  load: async (findingId) => {
    set({ itemsLoading: true, itemsError: null });
    try {
      const r = await api<{ retests?: RawRetest[] }>(`/api/exploration/findings/${encodeURIComponent(findingId)}/retests`);
      set({ items: (r.retests ?? []).map(mapRetest), itemsFindingId: findingId, itemsLoading: false });
    } catch (e) {
      set({ itemsLoading: false, itemsError: e instanceof ApiError ? e.message : "加载失败" });
    }
  },

  loadActive: async () => {
    // 列表角标轮询是尽力而为:失败降级为空表,不打扰主内容
    try {
      const r = await api<{ retests?: RawRetest[] }>("/api/exploration/findings/retests/active");
      set({
        active: (r.retests ?? []).map((r2) => ({
          id: String(r2.id ?? ""),
          findingId: String(r2.finding_id ?? ""),
          conversationId: typeof r2.conversation_id === "number" ? r2.conversation_id : 0,
          status: r2.status ?? "pending",
        })),
      });
    } catch {
      set({ active: [] });
    }
  },

  start: async (findingId, notes) => {
    set({ starting: true, startError: null });
    try {
      // 与 server 一致:notes 去首尾空白(上限 4000 字由 server 校验)
      const r = await api<{ retest?: RawRetest; created?: boolean }>(
        `/api/exploration/findings/${encodeURIComponent(findingId)}/retests`,
        { method: "POST", body: JSON.stringify({ notes: notes.trim() }) },
      );
      const retest = r.retest ? mapRetest(r.retest) : null;
      if (retest) {
        // 新记录插到列表首位(与上游 onStarted 语义一致);随后由调用方决定是否整表刷新
        const rest = get().items.filter((it) => it.id !== retest.id);
        set({ items: [retest, ...rest], itemsFindingId: findingId });
      }
      set({ starting: false });
      return r.created ?? Boolean(retest);
    } catch (e) {
      set({ starting: false, startError: e instanceof ApiError ? e.message : "发起复测失败" });
      return null;
    }
  },

  reset: () =>
    set({
      itemsFindingId: null,
      items: [],
      itemsLoading: false,
      itemsError: null,
      active: [],
      starting: false,
      startError: null,
    }),
}));
