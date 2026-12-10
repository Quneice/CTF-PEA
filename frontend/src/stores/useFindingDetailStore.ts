// stores/useFindingDetailStore.ts — 漏洞详情页数据面(Task 14)。
// 契约(server/server.go getFinding / patchFinding / generateFindingReport,已 grep 核实):
// - GET  /api/exploration/findings/{id}[?context_task=] → FindingDTO
//     (report 仅详情接口返回;context_task 校验来源可见性并回填 source_task_id/inherited)
// - PATCH /api/exploration/findings/{id} body {status?|severity?} → 更新后的 FindingDTO
//     (severity 同步镜像到探索节点;id 为独立 findings 表 id = finding_id)
// - POST /api/exploration/findings/{id}/generate-report body {} → 202
//     {queued,agent_key,finding_id,finding_node_id,conversation_id}
//     异步语义:reporter 落库后 finding.report 才有值,页面 2s 后重拉(上游同语义)。
import { create } from "zustand";
import { ApiError, api } from "../lib/api";
import { num, strId } from "./findingDto";

export interface FindingDetailAsset {
  id: string;
  type: string;
  label: string;
}

/** 详情页漏洞 VM(FindingDTO camel 化;比列表 FindingRow 多报告/证据版本/继承上下文)。 */
export interface FindingDetailVm {
  id: string;
  findingId: string;
  caseId: string;
  vulnClass: string;
  name: string;
  severity: string;
  /** confirmed | likely | suspected (report-quality grading) */
  confidence: string;
  /** output | time | oob | error | other | unknown */
  evidenceType: string;
  endpoint: string;
  parameter: string;
  status: string;
  summary: string;
  evidence: string;
  report: string;
  /** 证据版本领先于报告版本 → 报告可能过时(server report_stale) */
  reportStale: boolean;
  /** 报告对话(自动生成的结构化报告跑在 reporter 会话里) */
  reportConversationId: number | null;
  trafficCount: number;
  evidenceVersion: number;
  reportEvidenceVersion: number;
  taskId: string;
  taskDescription: string;
  sourceTaskId: string;
  inherited: boolean;
  assets: FindingDetailAsset[];
  ts: string;
}

/** server FindingDTO 的原始形状(字段保持 snake_case)。 */
export interface RawFindingDetail {
  id?: string | number;
  finding_id?: string | number;
  case_id?: string;
  vulnclass?: string;
  name?: string;
  severity?: string;
  confidence?: string;
  evidence_type?: string;
  endpoint?: string;
  parameter?: string;
  status?: string;
  summary?: string;
  evidence?: string;
  report?: string;
  report_stale?: boolean;
  report_conversation_id?: number | null;
  traffic_count?: number;
  evidence_version?: number;
  report_evidence_version?: number;
  task_id?: string | number;
  task_description?: string;
  source_task_id?: string | number;
  inherited?: boolean;
  assets?: { id?: string | number; type?: string; label?: string }[];
  ts?: string;
}

export function mapFindingDetail(r: RawFindingDetail): FindingDetailVm {
  return {
    id: strId(r.id),
    findingId: strId(r.finding_id ?? r.id),
    caseId: r.case_id ?? "",
    vulnClass: r.vulnclass ?? "",
    name: r.name || r.vulnclass || "未命名漏洞",
    severity: r.severity ?? "low",
    confidence: r.confidence ?? "",
    evidenceType: r.evidence_type ?? "",
    endpoint: r.endpoint ?? "",
    parameter: r.parameter ?? "",
    status: r.status ?? "pending",
    summary: r.summary ?? "",
    evidence: r.evidence ?? "",
    report: r.report ?? "",
    reportStale: r.report_stale === true,
    reportConversationId: typeof r.report_conversation_id === "number" ? r.report_conversation_id : null,
    trafficCount: num(r.traffic_count),
    evidenceVersion: num(r.evidence_version),
    reportEvidenceVersion: num(r.report_evidence_version),
    taskId: strId(r.task_id),
    taskDescription: r.task_description ?? "",
    sourceTaskId: strId(r.source_task_id),
    inherited: r.inherited === true,
    assets: (r.assets ?? []).map((a) => ({ id: strId(a.id), type: a.type ?? "", label: a.label ?? "" })),
    ts: r.ts ?? "",
  };
}

export interface FindingDetailPatchBody {
  status?: string;
  severity?: string;
}

interface GenerateReportResponse {
  queued?: boolean;
  conversation_id?: number;
}

interface FindingDetailState {
  finding: FindingDetailVm | null;
  loading: boolean;
  /** 首次加载完成(含失败):区分"加载中"与"找不到" */
  loaded: boolean;
  error: string | null;
  patching: boolean;
  patchError: string | null;
  generating: boolean;
  generateError: string | null;
  /** 最近一次 generate-report 排队返回的报告会话 id(报告对话入口) */
  reportConversationId: number | null;
  load: (id: string, contextTask?: string) => Promise<void>;
  /** PATCH 不带 context_task(server patchFinding 只按 id 定位;继承项由页面层拦截) */
  patch: (id: string, body: FindingDetailPatchBody) => Promise<FindingDetailVm | null>;
  /** 生成报告:成功返回排队会话 id,失败返回 null */
  generateReport: (id: string) => Promise<number | null>;
  reset: () => void;
}

function message(e: unknown, fallback: string): string {
  return e instanceof ApiError ? e.message : fallback;
}

export const useFindingDetailStore = create<FindingDetailState>()((set, get) => {
  // 过期响应守卫:详情请求序号,切换 id 时旧响应直接丢弃
  let seq = 0;

  return {
    finding: null,
    loading: false,
    loaded: false,
    error: null,
    patching: false,
    patchError: null,
    generating: false,
    generateError: null,
    reportConversationId: null,

    load: async (id, contextTask) => {
      const request = ++seq;
      if (!id.trim()) {
        set({ finding: null, loading: false, loaded: true, error: null });
        return;
      }
      const q = contextTask ? `?context_task=${encodeURIComponent(contextTask)}` : "";
      set({ loading: true, error: null });
      try {
        const r = await api<RawFindingDetail>(`/api/exploration/findings/${encodeURIComponent(id)}${q}`);
        if (request !== seq) return; // 期间已切换 id
        set({ finding: mapFindingDetail(r), loading: false, loaded: true, error: null });
      } catch (e) {
        if (request !== seq) return;
        set({ finding: null, loading: false, loaded: true, error: message(e, "加载失败") });
      }
    },

    patch: async (id, body) => {
      const payload: FindingDetailPatchBody = {};
      if (body.status) payload.status = body.status;
      if (body.severity) payload.severity = body.severity;
      if (!id || (!payload.status && !payload.severity)) return null;
      set({ patching: true, patchError: null });
      try {
        const r = await api<RawFindingDetail>(`/api/exploration/findings/${encodeURIComponent(id)}`, {
          method: "PATCH",
          body: JSON.stringify(payload),
        });
        const updated = mapFindingDetail(r);
        if (get().finding?.id === updated.id) set({ finding: updated });
        set({ patching: false });
        return updated;
      } catch (e) {
        set({ patching: false, patchError: message(e, "处置失败") });
        return null;
      }
    },

    generateReport: async (id) => {
      if (!id) return null;
      set({ generating: true, generateError: null });
      try {
        const r = await api<GenerateReportResponse>(
          `/api/exploration/findings/${encodeURIComponent(id)}/generate-report`,
          { method: "POST", body: JSON.stringify({}) },
        );
        const convId = typeof r.conversation_id === "number" ? r.conversation_id : null;
        set({ generating: false, reportConversationId: convId });
        return convId;
      } catch (e) {
        set({ generating: false, generateError: message(e, "生成报告失败") });
        return null;
      }
    },

    reset: () => {
      seq += 1; // 作废在途响应
      set({
        finding: null,
        loading: false,
        loaded: false,
        error: null,
        patching: false,
        patchError: null,
        generating: false,
        generateError: null,
        reportConversationId: null,
      });
    },
  };
});
