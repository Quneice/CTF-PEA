// stores/useFindingCaseStore.ts — 漏洞归并 case 页数据面(Task 14)。
// 契约(server/server.go 939-944 路由、server/finding_cases.go,已 grep 核实):
// - GET    /api/exploration/finding-cases/{id}[?context_task=] → {case: FindingCase, events: FindingCaseEvent[]}
//     (FindingCase 带 report/severity_reason/version/report_version/active/严重度计数;
//      context_task 校验可见性,继承组写操作 403「继承漏洞组只读」)
// - GET    /api/exploration/finding-cases/{id}/members?page&limit[&context_task=]
//          → {items: FindingDTO[], total, page, page_size}(分页参数 server 上限 100)
// - DELETE /api/exploration/finding-cases/{id}/members/{fid} body {reason?} → {ok:true}
//     (reason 缺省「人工移出归并组」;version 变化 → 刷新 case + members)
// - POST   /api/exploration/finding-case-review[?context_task=] body {case_id} → 202 {runs:[…]}
//     case 重生成:server 无 /regenerate 路由;上游 regenerateFindingCase 即 review 端点带
//     case_id(Ruling-3 按桌面 server 实际注册对接),由 reporter 对全组成员重跑归并整理。
import { create } from "zustand";
import { ApiError, api } from "../lib/api";
import { mapFinding, num, strId, type FindingRow, type RawFinding } from "./findingDto";

/** case 详情 VM(server db.FindingCase camel 化;含列表 DTO 没有的 report/severity_reason)。 */
export interface FindingCaseDetailVm {
  id: string;
  taskId: string;
  title: string;
  reason: string;
  severity: string;
  severityReason: string;
  report: string;
  /** 成员/证据变化推进 version;统一报告落后于 version 即待更新 */
  version: number;
  reportVersion: number;
  active: boolean;
  count: number;
  critical: number;
  high: number;
  medium: number;
  low: number;
  createdAt: string;
}

export interface RawCaseDetail {
  id?: number | string;
  task_id?: number | string | null;
  title?: string;
  reason?: string;
  severity?: string;
  severity_reason?: string;
  report?: string;
  version?: number;
  report_version?: number;
  active?: boolean;
  count?: number;
  critical?: number;
  high?: number;
  medium?: number;
  low?: number;
  created_at?: string;
}

export function mapCaseDetail(c: RawCaseDetail): FindingCaseDetailVm {
  return {
    id: strId(c.id),
    taskId: strId(c.task_id),
    title: c.title ?? "",
    reason: c.reason ?? "",
    severity: c.severity ?? "",
    severityReason: c.severity_reason ?? "",
    report: c.report ?? "",
    version: num(c.version),
    reportVersion: num(c.report_version),
    active: c.active !== false,
    count: num(c.count),
    critical: num(c.critical),
    high: num(c.high),
    medium: num(c.medium),
    low: num(c.low),
    createdAt: c.created_at ?? "",
  };
}

/** case 事件 VM(归并/移出/成员删除/报告更新审计)。 */
export interface FindingCaseEventVm {
  id: string;
  action: string;
  actor: string;
  reason: string;
  findingIds: string[];
  createdAt: string;
}

export interface RawCaseEvent {
  id?: number | string;
  action?: string;
  actor?: string;
  reason?: string;
  finding_ids?: (number | string)[];
  created_at?: string;
}

export function mapCaseEvent(e: RawCaseEvent): FindingCaseEventVm {
  return {
    id: strId(e.id),
    action: e.action ?? "",
    actor: e.actor ?? "",
    reason: e.reason ?? "",
    findingIds: (e.finding_ids ?? []).map((v) => strId(v)),
    createdAt: e.created_at ?? "",
  };
}

/** 成员移出默认理由(server 空值兜底同文案) */
export const DEFAULT_REMOVE_REASON = "人工移出归并组";

const MEMBERS_PAGE_SIZE = 100;

interface FindingCaseState {
  /** 当前 caseId(load 后回填;过期响应守卫依据) */
  caseId: string | null;
  detail: FindingCaseDetailVm | null;
  events: FindingCaseEventVm[];
  members: FindingRow[];
  membersTotal: number;
  loading: boolean;
  loaded: boolean;
  error: string | null;
  membersLoading: boolean;
  membersError: string | null;
  removing: boolean;
  removeError: string | null;
  regenerating: boolean;
  regenerateError: string | null;
  /** 拉 case 详情 + 成员列表(并发;contextTask 透传两个请求) */
  load: (id: string, contextTask?: string) => Promise<void>;
  /** 移出成员:DELETE 后刷新 case+members(version 已推进) */
  removeMember: (id: string, fid: string, opts?: { reason?: string; contextTask?: string }) => Promise<boolean>;
  /** 批量移出:逐个 DELETE,全部成功后统一刷新一次(上游模式,避免 N×2 请求闪烁);任一失败即停 */
  removeMembers: (id: string, fids: string[], opts?: { reason?: string; contextTask?: string }) => Promise<boolean>;
  /** 重生成:review 端点带 case_id,reporter 重跑归并整理 */
  regenerate: (id: string, contextTask?: string) => Promise<boolean>;
  reset: () => void;
}

function message(e: unknown, fallback: string): string {
  return e instanceof ApiError ? e.message : fallback;
}

export const useFindingCaseStore = create<FindingCaseState>()((set, get) => {
  // 过期响应守卫:case 详情与成员各自的请求序号(移出后刷新也走同一守卫)
  const seq = { detail: 0, members: 0 };

  async function loadDetail(id: string, contextTask?: string): Promise<void> {
    const request = ++seq.detail;
    const q = contextTask ? `?context_task=${encodeURIComponent(contextTask)}` : "";
    set({ loading: true, error: null });
    try {
      const r = await api<{ case?: RawCaseDetail | null; events?: RawCaseEvent[] }>(
        `/api/exploration/finding-cases/${encodeURIComponent(id)}${q}`,
      );
      if (request !== seq.detail || get().caseId !== id) return;
      set({
        detail: r.case ? mapCaseDetail(r.case) : null,
        events: (r.events ?? []).map(mapCaseEvent),
        loading: false,
        loaded: true,
        error: null,
      });
    } catch (e) {
      if (request !== seq.detail || get().caseId !== id) return;
      set({ detail: null, events: [], loading: false, loaded: true, error: message(e, "加载失败") });
    }
  }

  async function loadMembers(id: string, contextTask?: string): Promise<void> {
    const request = ++seq.members;
    const q = contextTask ? `&context_task=${encodeURIComponent(contextTask)}` : "";
    set({ membersLoading: true, membersError: null });
    try {
      const r = await api<{ items?: RawFinding[]; total?: number }>(
        `/api/exploration/finding-cases/${encodeURIComponent(id)}/members?page=1&limit=${MEMBERS_PAGE_SIZE}${q}`,
      );
      if (request !== seq.members || get().caseId !== id) return;
      const items = (r.items ?? []).map(mapFinding);
      set({ members: items, membersTotal: num(r.total, items.length), membersLoading: false, membersError: null });
    } catch (e) {
      if (request !== seq.members || get().caseId !== id) return;
      set({ membersLoading: false, membersError: message(e, "成员加载失败") });
    }
  }

  return {
    caseId: null,
    detail: null,
    events: [],
    members: [],
    membersTotal: 0,
    loading: false,
    loaded: false,
    error: null,
    membersLoading: false,
    membersError: null,
    removing: false,
    removeError: null,
    regenerating: false,
    regenerateError: null,

    load: async (id, contextTask) => {
      if (!id.trim()) {
        seq.detail += 1;
        seq.members += 1;
        set({ caseId: null, detail: null, events: [], members: [], membersTotal: 0, loading: false, loaded: true, error: null });
        return;
      }
      set({ caseId: id });
      await Promise.all([loadDetail(id, contextTask), loadMembers(id, contextTask)]);
    },

    removeMember: async (id, fid, opts) => {
      return get().removeMembers(id, fid ? [fid] : [], opts);
    },

    removeMembers: async (id, fids, opts) => {
      if (!id || fids.length === 0) return false;
      set({ removing: true, removeError: null });
      const q = opts?.contextTask ? `?context_task=${encodeURIComponent(opts.contextTask)}` : "";
      for (const fid of fids) {
        try {
          await api<{ ok: boolean }>(
            `/api/exploration/finding-cases/${encodeURIComponent(id)}/members/${encodeURIComponent(fid)}${q}`,
            { method: "DELETE", body: JSON.stringify({ reason: opts?.reason?.trim() || DEFAULT_REMOVE_REASON }) },
          );
        } catch (e) {
          set({ removing: false, removeError: message(e, "移出失败") });
          return false;
        }
      }
      set({ removing: false });
      // 移出推进 case version:全部删完后统一刷新一次 case 头与成员列表
      await Promise.all([loadDetail(id, opts?.contextTask), loadMembers(id, opts?.contextTask)]);
      return true;
    },

    regenerate: async (id, contextTask) => {
      if (!id) return false;
      set({ regenerating: true, regenerateError: null });
      const q = contextTask ? `?context_task=${encodeURIComponent(contextTask)}` : "";
      try {
        await api<{ runs?: unknown[] }>(`/api/exploration/finding-case-review${q}`, {
          method: "POST",
          body: JSON.stringify({ case_id: id }),
        });
        set({ regenerating: false });
        return true;
      } catch (e) {
        set({ regenerating: false, regenerateError: message(e, "重生成失败") });
        return false;
      }
    },

    reset: () => {
      seq.detail += 1;
      seq.members += 1;
      set({
        caseId: null,
        detail: null,
        events: [],
        members: [],
        membersTotal: 0,
        loading: false,
        loaded: false,
        error: null,
        membersLoading: false,
        membersError: null,
        removing: false,
        removeError: null,
        regenerating: false,
        regenerateError: null,
      });
    },
  };
});
