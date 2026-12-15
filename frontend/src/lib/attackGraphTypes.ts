// lib/attackGraphTypes.ts — 攻击路径图(server/attack_graph.go)。
// 与“探索链路”不同:节点是资产/网段/跳板/漏洞,边是 reaches/via/trusts/entry/
// contains/has_finding,回答“攻击从入口走到内网哪台主机”。

export type AttackGraphKind = "external" | "asset" | "segment" | "pivot" | "finding";
export type AttackGraphRel = "entry" | "reaches" | "via" | "trusts" | "contains" | "has_finding";

export interface AttackGraphNode {
  id: string;
  kind: AttackGraphKind;
  label: string;
  sublabel?: string;
  assetId?: number;
  segmentId?: number;
  pivotId?: number;
  findingId?: number;
  ip?: string;
  url?: string;
  port?: number;
  appName?: string;
  serviceType?: string;
  networkPosition?: string;
  segmentLabel?: string;
  severity?: string;
  confidence?: string;
  status?: string;
  accessKind?: string;
  accessPrivilege?: string;
  findingCount?: number;
}

export interface AttackGraphEdge {
  src: string;
  dst: string;
  rel: AttackGraphRel;
  confidence?: string;
  phase?: string;
}

export interface AttackGraphData {
  nodes: AttackGraphNode[];
  edges: AttackGraphEdge[];
}

export const ATTACK_KINDS: AttackGraphKind[] = ["external", "asset", "segment", "pivot", "finding"];
export const ATTACK_RELS: AttackGraphRel[] = ["entry", "reaches", "via", "trusts", "contains", "has_finding"];

export function isAttackGraphKind(v: unknown): v is AttackGraphKind {
  return typeof v === "string" && (ATTACK_KINDS as string[]).includes(v);
}

export function isAttackGraphRel(v: unknown): v is AttackGraphRel {
  return typeof v === "string" && (ATTACK_RELS as string[]).includes(v);
}
