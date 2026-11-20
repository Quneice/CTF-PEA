// stores/useFindingsStore.ts — 全局发现页(独立 findings 表,分页+筛选)。
// GET /api/exploration/findings?page=&limit=&severity=&status=&q= → {items,total,page,page_size}
// (无分页参数时返回裸数组 — 兼容两种形态)
import { create } from "zustand";
import { ApiError, api } from "../lib/api";

export interface FindingRow {
  id: string;
  findingId: string;
  vulnclass: string;
  name: string;
  severity: string;
  status: string;
  summary: string;
  taskId: string;
  ts: string;
}

interface RawFinding {
  id?: string;
  finding_id?: string;
  vulnclass?: string;
  name?: string;
  severity?: string;
  status?: string;
  summary?: string;
  task_id?: string;
  ts?: string;
}

interface FindingsState {
  items: FindingRow[];
  total: number;
  page: number;
  pageSize: number;
  severityFilter: string;
  statusFilter: string;
  query: string;
  loading: boolean;
  error: string | null;
  load: () => Promise<void>;
  setPage: (p: number) => void;
  setSeverityFilter: (v: string) => void;
  setStatusFilter: (v: string) => void;
  setQuery: (v: string) => void;
}

function mapFinding(f: RawFinding): FindingRow {
  return {
    id: f.id ?? "",
    findingId: f.finding_id ?? f.id ?? "",
    vulnclass: f.vulnclass ?? "",
    name: f.name || f.vulnclass || "未命名漏洞",
    severity: f.severity ?? "low",
    status: f.status ?? "pending",
    summary: f.summary ?? "",
    taskId: f.task_id ?? "",
    ts: f.ts ?? "",
  };
}

export const useFindingsStore = create<FindingsState>()((set, get) => ({
  items: [],
  total: 0,
  page: 1,
  pageSize: 20,
  severityFilter: "",
  statusFilter: "",
  query: "",
  loading: false,
  error: null,

  load: async () => {
    const { page, pageSize, severityFilter, statusFilter, query } = get();
    const params = new URLSearchParams();
    params.set("page", String(page));
    params.set("limit", String(pageSize));
    if (severityFilter) params.set("severity", severityFilter);
    if (statusFilter) params.set("status", statusFilter);
    if (query) params.set("q", query);
    set({ loading: true, error: null });
    try {
      const res = await api<unknown>(`/api/exploration/findings?${params.toString()}`);
      // 兼容两种返回:{items,total,...} 分页包装 | 裸数组
      let items: FindingRow[] = [];
      let total = 0;
      if (Array.isArray(res)) {
        items = res.map(mapFinding);
        total = items.length;
      } else if (res && typeof res === "object") {
        const r = res as { items?: RawFinding[]; total?: number };
        items = (r.items ?? []).map(mapFinding);
        total = r.total ?? items.length;
      }
      set({ items, total, loading: false });
    } catch (e) {
      set({ loading: false, error: e instanceof ApiError ? e.message : "加载失败" });
    }
  },

  setPage: (p) => set({ page: Math.max(1, p) }),
  setSeverityFilter: (v) => set({ severityFilter: v, page: 1 }),
  setStatusFilter: (v) => set({ statusFilter: v, page: 1 }),
  setQuery: (v) => set({ query: v, page: 1 }),
}));
