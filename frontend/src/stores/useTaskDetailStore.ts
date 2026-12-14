// stores/useTaskDetailStore.ts — 任务详情三 tab 数据装配。
// overview: GET /api/tasks/{id}         → TaskDTO
// sessions: GET /api/exploration/main-sessions?task=<id> → {sessions:[{seq,created_at}],current}
// findings: GET /api/exploration/findings?task=<id>      → FindingDTO[](节点态)
import { create } from "zustand";
import { ApiError, api, updateTaskMetadata } from "../lib/api";
import { mapFindingAssets, type FindingAssetVm, type RawFindingAsset } from "./findingDto";
import type { FindingSeverity } from "./useTasksStore";

export interface TaskOverview {
  id: string;
  name: string;
  description: string;
  goal: string;
  remark: string;
  status: string;
  paused: boolean;
  shareGlobalAssets?: boolean;
  goalsTotal: number;
  goalsMet: number;
  inFlight: number;
  findings: FindingSeverity;
  findingsTotal: number;
  tokens: { input: number; output: number };
  createdAt: string;
}

export interface MainSession {
  seq: number;
  createdAt: string;
}

export interface TaskFinding {
  id: string;
  /** 独立 findings 表记录 id(server FindingDTO finding_id);空=无记录,不可编辑处置状态 */
  findingId: string;
  /** 继承自关联任务的漏洞组为只读 */
  inherited: boolean;
  vulnclass: string;
  name: string;
  severity: string;
  status: string;
  summary: string;
  ts: string;
  /** 关联资产(含 IP/端口),任务发现页据此展示漏洞→目标对应关系。 */
  assets?: FindingAssetVm[];
}

interface RawOverview {
  id?: string;
  name?: string;
  description?: string;
  goal?: string;
  remark?: string;
  status?: string;
  paused?: boolean;
  share_global_assets?: boolean;
  goals_total?: number;
  goals_met?: number;
  in_flight?: number;
  created_at?: string;
  findings?: Partial<FindingSeverity>;
  tokens?: { input_tokens?: number; output_tokens?: number };
}

interface RawFinding {
  id?: string;
  finding_id?: string;
  inherited?: boolean;
  vulnclass?: string;
  name?: string;
  severity?: string;
  status?: string;
  summary?: string;
  ts?: string;
  assets?: RawFindingAsset[];
}

interface TaskDetailState {
  taskId: string | null;
  overview: TaskOverview | null;
  sessions: MainSession[];
  currentSession: number;
  findings: TaskFinding[];
  loading: boolean;
  error: string | null;
  open: (id: string) => Promise<void>;
  control: (action: "pause" | "resume") => Promise<boolean>;
  setShareGlobalAssets: (value: boolean) => Promise<void>;
  /** 处置状态 PATCH 成功后就地更新对应行(按节点 id),无需重新拉接口 */
  updateFindingStatus: (nodeId: string, status: string) => void;
  close: () => void;
}

function mapOverview(t: RawOverview): TaskOverview {
  const f = t.findings ?? {};
  const findings: FindingSeverity = {
    critical: f.critical ?? 0,
    high: f.high ?? 0,
    medium: f.medium ?? 0,
    low: f.low ?? 0,
  };
  return {
    id: t.id ?? "",
    name: t.name || "未命名任务",
    description: t.description ?? "",
    goal: t.goal ?? "",
    remark: t.remark ?? "",
    status: t.status ?? "created",
    paused: t.paused ?? false,
    shareGlobalAssets: t.share_global_assets ?? false,
    goalsTotal: t.goals_total ?? 0,
    goalsMet: t.goals_met ?? 0,
    inFlight: t.in_flight ?? 0,
    findings,
    findingsTotal: findings.critical + findings.high + findings.medium + findings.low,
    tokens: { input: t.tokens?.input_tokens ?? 0, output: t.tokens?.output_tokens ?? 0 },
    createdAt: t.created_at ?? "",
  };
}

function mapFinding(f: RawFinding): TaskFinding {
  return {
    id: f.id ?? "",
    findingId: f.finding_id ?? "",
    inherited: f.inherited ?? false,
    vulnclass: f.vulnclass ?? "",
    name: f.name || f.vulnclass || "未命名漏洞",
    severity: f.severity ?? "low",
    status: f.status ?? "pending",
    summary: f.summary ?? "",
    ts: f.ts ?? "",
    assets: mapFindingAssets(f.assets),
  };
}

export const useTaskDetailStore = create<TaskDetailState>()((set, get) => ({
  taskId: null,
  overview: null,
  sessions: [],
  currentSession: 0,
  findings: [],
  loading: false,
  error: null,

  open: async (id) => {
    set({ taskId: id, loading: true, error: null });
    // overview 404 → error;sessions/findings 失败降级为空态不阻塞整页
    const overviewP = api<RawOverview>(`/api/tasks/${id}`)
      .then((t) => ({ ok: true as const, t }))
      .catch((e) => ({ ok: false as const, e }));
    const sessionsP = api<{ sessions: { seq: number; created_at?: string }[]; current: number }>(
      `/api/exploration/main-sessions?task=${id}`,
    ).catch(() => null);
    const findingsP = api<RawFinding[]>(`/api/exploration/findings?task=${id}`).catch(() => null);

    const [ov, ses, fnd] = await Promise.all([overviewP, sessionsP, findingsP]);
    if (!ov.ok) {
      set({ loading: false, error: ov.e instanceof ApiError ? ov.e.message : "加载失败" });
      return;
    }
    set({
      overview: mapOverview(ov.t),
      sessions: (ses?.sessions ?? []).map((s) => ({ seq: s.seq, createdAt: s.created_at ?? "" })),
      currentSession: ses?.current ?? 0,
      findings: (fnd ?? []).map(mapFinding),
      loading: false,
    });
  },

  control: async (action) => {
    const id = get().taskId;
    if (!id) return false;
    try {
      await api(`/api/tasks/${id}/control`, { method: "POST", body: JSON.stringify({ action }) });
      await get().open(id); // 刷新 overview 状态
      return true;
    } catch (e) {
      set({ error: e instanceof ApiError ? e.message : "操作失败" });
      return false;
    }
  },

  setShareGlobalAssets: async (value) => {
    const id = get().taskId;
    if (!id) return;
    try {
      await updateTaskMetadata(id, { share_global_assets: value });
      set((s) => (s.overview ? { overview: { ...s.overview, shareGlobalAssets: value } } : {}));
    } catch (e) {
      set({ error: e instanceof ApiError ? e.message : "更新共享全局资产失败" });
    }
  },

  updateFindingStatus: (nodeId, status) => {
    set((s) => ({
      findings: s.findings.map((f) => (f.id === nodeId ? { ...f, status } : f)),
    }));
  },

  close: () => set({ taskId: null, overview: null, sessions: [], currentSession: 0, findings: [] }),
}));
