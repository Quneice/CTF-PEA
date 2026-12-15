// stores/useAttackGraphStore.ts — 攻击路径图数据面。
// GET /api/tasks/{id}/attack-graph → {nodes, edges}(snake_case, server/attack_graph.go)。

import { create } from "zustand";
import { api } from "../lib/api";
import {
  isAttackGraphKind,
  isAttackGraphRel,
  type AttackGraphData,
  type AttackGraphEdge,
  type AttackGraphNode,
} from "../lib/attackGraphTypes";

interface RawAttackNode {
  id?: unknown;
  kind?: unknown;
  label?: unknown;
  sublabel?: unknown;
  asset_id?: unknown;
  segment_id?: unknown;
  pivot_id?: unknown;
  finding_id?: unknown;
  ip?: unknown;
  url?: unknown;
  port?: unknown;
  app_name?: unknown;
  service_type?: unknown;
  network_position?: unknown;
  segment_label?: unknown;
  severity?: unknown;
  confidence?: unknown;
  status?: unknown;
  access_kind?: unknown;
  access_privilege?: unknown;
  finding_count?: unknown;
}

interface RawAttackEdge {
  src?: unknown;
  dst?: unknown;
  rel?: unknown;
  confidence?: unknown;
  phase?: unknown;
}

function str(v: unknown): string {
  return typeof v === "string" ? v : "";
}

function num(v: unknown): number | undefined {
  if (v == null || v === "") return undefined;
  const n = Number(v);
  return Number.isFinite(n) ? n : undefined;
}

export function mapAttackNode(raw: RawAttackNode): AttackGraphNode {
  return {
    id: str(raw.id),
    kind: isAttackGraphKind(raw.kind) ? raw.kind : "asset",
    label: str(raw.label),
    sublabel: str(raw.sublabel) || undefined,
    assetId: num(raw.asset_id),
    segmentId: num(raw.segment_id),
    pivotId: num(raw.pivot_id),
    findingId: num(raw.finding_id),
    ip: str(raw.ip) || undefined,
    url: str(raw.url) || undefined,
    port: num(raw.port),
    appName: str(raw.app_name) || undefined,
    serviceType: str(raw.service_type) || undefined,
    networkPosition: str(raw.network_position) || undefined,
    segmentLabel: str(raw.segment_label) || undefined,
    severity: str(raw.severity) || undefined,
    confidence: str(raw.confidence) || undefined,
    status: str(raw.status) || undefined,
    accessKind: str(raw.access_kind) || undefined,
    accessPrivilege: str(raw.access_privilege) || undefined,
    findingCount: num(raw.finding_count),
  };
}

export function mapAttackEdge(raw: RawAttackEdge): AttackGraphEdge {
  return {
    src: str(raw.src),
    dst: str(raw.dst),
    rel: isAttackGraphRel(raw.rel) ? raw.rel : "reaches",
    confidence: str(raw.confidence) || undefined,
    phase: str(raw.phase) || undefined,
  };
}

function graphOf(resp: unknown): AttackGraphData {
  const obj = resp != null && typeof resp === "object" ? (resp as Record<string, unknown>) : {};
  const nodes = Array.isArray(obj.nodes) ? obj.nodes : [];
  const edges = Array.isArray(obj.edges) ? obj.edges : [];
  return {
    nodes: nodes.map((n) => mapAttackNode(n as RawAttackNode)).filter((n) => n.id !== ""),
    edges: edges.map((e) => mapAttackEdge(e as RawAttackEdge)).filter((e) => e.src && e.dst),
  };
}

function graphSig(data: AttackGraphData): string {
  return JSON.stringify([
    data.nodes.map((n) => [n.id, n.kind, n.label, n.sublabel, n.findingCount, n.accessKind, n.accessPrivilege]),
    data.edges.map((e) => [e.src, e.rel, e.dst]),
  ]);
}

interface AttackGraphState extends AttackGraphData {
  taskId: string | null;
  loading: boolean;
  error: string | null;
  load: (taskId: string) => Promise<void>;
  refresh: () => Promise<void>;
  clear: () => void;
}

async function fetchGraph(
  set: (partial: Partial<AttackGraphState>) => void,
  get: () => AttackGraphState,
  taskId: string,
): Promise<void> {
  try {
    const data = graphOf(await api<unknown>(`/api/tasks/${encodeURIComponent(taskId)}/attack-graph`));
    if (get().taskId !== taskId) return;
    if (graphSig(data) !== graphSig({ nodes: get().nodes, edges: get().edges })) {
      set({ nodes: data.nodes, edges: data.edges, error: null });
    }
    set({ loading: false });
  } catch (e) {
    if (get().taskId !== taskId) return;
    set({ loading: false, error: e instanceof Error ? e.message : "加载攻击路径失败" });
  }
}

export const useAttackGraphStore = create<AttackGraphState>()((set, get) => ({
  taskId: null,
  nodes: [],
  edges: [],
  loading: false,
  error: null,

  load: async (taskId) => {
    if (get().taskId !== taskId) set({ taskId, nodes: [], edges: [], error: null, loading: true });
    await fetchGraph(set, get, taskId);
  },

  refresh: async () => {
    const taskId = get().taskId;
    if (!taskId) return;
    await fetchGraph(set, get, taskId);
  },

  clear: () => set({ taskId: null, nodes: [], edges: [], loading: false, error: null }),
}));
