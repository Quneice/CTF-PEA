// lib/coverageLayout.ts — 资产覆盖图的纯函数布局(分组折叠 / 分区 / 数据库识别)。
// 契约(lib/types.ts CoverageGraphNode/CoverageGraphEdge,已 grep 核实;上游语义对照
// up:web/src/app/(main)/function/tasks/detail/_tabs/coverage-graph-tab.tsx 的内联折叠逻辑):
// - 节点 kind 七值:company|root_domain|subdomain|ip|service|app|endpoint
// - 边是 child→parent 包含关系(db/task_scope.go CoverageGraphEdge 注释),故「父」= dst
// - zone/zone_reason 是后端按真实地址/资产证据算出的权威分区(db coverageZone);无 zone
//   时前端才按 kind 回退,避免把公网 endpoint 误放内网
// 全部导出为确定性纯函数,可直接单测(折叠 roundtrip / zone 三值 / databaseEngine 识别)。
import type { LucideIcon } from "lucide-react";
import { AppWindow, Building2, GitBranch, Globe, Link2, Network, Radio, Server, Waypoints } from "lucide-react";
import type { CoverageGraphNode } from "./types";

export type CoverageKind = CoverageGraphNode["kind"];
export type Zone = "internet" | "boundary" | "internal";
export const ZONES: Zone[] = ["internet", "boundary", "internal"];

/** kind 全集(完备性锚定;store 映射未知 kind 时兜底 endpoint)。 */
export const COVERAGE_KINDS: CoverageKind[] = [
  "company",
  "root_domain",
  "subdomain",
  "ip",
  "service",
  "app",
  "endpoint",
  "segment",
  "pivot",
];

export function isCoverageKind(v: unknown): v is CoverageKind {
  return typeof v === "string" && (COVERAGE_KINDS as string[]).includes(v);
}

/** kind → 中文标签 / 图例底色 / G6 节点色(hex)/ 节点尺寸。语义对照上游 kindMeta。 */
export const COVERAGE_KIND_META: Record<
  CoverageKind,
  { label: string; icon: LucideIcon; iconBg: string; hex: string; size: number }
> = {
  company: { label: "公司", icon: Building2, iconBg: "bg-slate-500", hex: "#64748b", size: 46 },
  root_domain: { label: "根域名", icon: Globe, iconBg: "bg-indigo-500", hex: "#6366f1", size: 38 },
  subdomain: { label: "子域名", icon: Waypoints, iconBg: "bg-blue-500", hex: "#3b82f6", size: 30 },
  ip: { label: "IP", icon: Server, iconBg: "bg-cyan-600", hex: "#0891b2", size: 28 },
  service: { label: "服务", icon: Radio, iconBg: "bg-amber-500", hex: "#f59e0b", size: 26 },
  app: { label: "应用", icon: AppWindow, iconBg: "bg-fuchsia-500", hex: "#d946ef", size: 26 },
  endpoint: { label: "接口", icon: Link2, iconBg: "bg-rose-500", hex: "#f43f5e", size: 20 },
  segment: { label: "网段", icon: Network, iconBg: "bg-teal-600", hex: "#0d9488", size: 30 },
  pivot: { label: "跳板", icon: GitBranch, iconBg: "bg-violet-600", hex: "#7c3aed", size: 26 },
};

/** zone → 中文标签 / 说明 / 画布列中心 x。三区自左向右:互联网 → 边界 → 内网。 */
export const ZONE_META: Record<Zone, { label: string; description: string }> = {
  internet: { label: "互联网区", description: "公网域名、公共 IP 与外部入口" },
  boundary: { label: "边界区", description: "对外暴露的服务与应用" },
  internal: { label: "内网区", description: "私有地址承载的业务与数据库" },
};

/** 三区列中心 x(与 assignZonePositions / 分区背景列对齐)。 */
export const ZONE_X: Record<Zone, number> = { internet: 170, boundary: 620, internal: 1070 };

/**
 * 分区:后端 zone 是权威(公网 ip→internet 由 server 算好写进 zone);
 * 仅旧数据缺 zone 时按 kind 回退(域名族/IP→internet,service→boundary,其余→internal)。
 */
export function computeZone(node: CoverageGraphNode): Zone {
  if (node.zone === "internet" || node.zone === "boundary" || node.zone === "internal") return node.zone;
  switch (node.kind) {
    case "company":
    case "root_domain":
    case "subdomain":
    case "ip":
      return "internet";
    case "service":
      return "boundary";
    case "segment":
      if (node.segmentLayer === "internet" || node.segmentLayer === "boundary" || node.segmentLayer === "internal") {
        return node.segmentLayer;
      }
      return "internal";
    case "pivot":
      return "internal";
    default:
      return "internal";
  }
}

export type DatabaseEngine = "mysql" | "sqlserver" | "postgres" | "redis" | "database";

/** 数据库引擎识别:serviceType/label/pageTitle 里找引擎关键词;null = 非数据库。 */
export function databaseEngine(node: CoverageGraphNode): DatabaseEngine | null {
  const raw = `${node.serviceType ?? ""} ${node.label} ${node.pageTitle ?? ""}`.toLowerCase();
  if (/mysql|mariadb/.test(raw)) return "mysql";
  if (/sql\s*server|mssql|microsoft sql/.test(raw)) return "sqlserver";
  if (/postgres|postgresql/.test(raw)) return "postgres";
  if (/redis/.test(raw)) return "redis";
  if (/database|数据库|dbms|oracle|mongodb|mongo|clickhouse/.test(raw)) return "database";
  return null;
}

export function isDatabase(node: CoverageGraphNode): boolean {
  return databaseEngine(node) !== null;
}

// ---------------------------------------------------------------------------
// kind 分组折叠:同一父节点下的孩子按 kind 分组,折叠组隐藏全部成员(级联含孙代)
// 并产出一个「折叠节点」代表该组;折叠后子孙的对外边并入折叠节点,展开即还原。
// ---------------------------------------------------------------------------

/** kind 分组键:父节点 key + "::" + kind。 */
export function groupKeyOf(parentKey: string, kind: CoverageKind): string {
  return `${parentKey}::${kind}`;
}

/** 折叠节点 key(不会与资产 key `a:*`/`c:*`/`r:*` 冲突)。 */
export function foldKeyOfGroup(groupKey: string): string {
  return `fold:${groupKey}`;
}

/** 折叠组节点:fold=true,key 为合成 key,hidden 是被藏起的全部子孙(级联)。 */
export interface FoldLayoutNode {
  fold: true;
  key: string;
  groupKey: string;
  parentKey: string;
  kind: CoverageKind;
  zone: Zone;
  /** 被折叠隐藏的成员(含级联孙代);已按 未测在前+label 排序,确定性。 */
  hidden: CoverageGraphNode[];
}

/** 真实资产节点:fold=false,zone 已按 computeZone 归一(必有值)。 */
export interface AssetLayoutNode {
  fold: false;
  key: string;
  kind: CoverageKind;
  zone: Zone;
  node: CoverageGraphNode;
}

export type LayoutNode = FoldLayoutNode | AssetLayoutNode;

export interface LayoutEdge {
  src: string;
  dst: string;
  /** 非空表示可达/信任边（reaches/via/trusts）。 */
  rel?: string;
}

/** 成员排序:已测在前,再按 label;折叠抽屉与 hidden 数组顺序稳定。 */
function sortMembers(a: CoverageGraphNode, b: CoverageGraphNode): number {
  if (a.tested !== b.tested) return a.tested ? -1 : 1;
  return (a.label || "").localeCompare(b.label || "");
}

/**
 * 全图 → 当前可见布局。collapsed 是「已折叠的 kind 分组键」集合:
 * - 组被折叠:该组全部成员级联隐藏(孙代一并),产出一个折叠节点挂在父下;
 *   指向隐藏成员的边重定向到折叠节点(组内边消失),对外的跨组边得以保留;
 * - 组展开(或 collapsed 为空):成员原样可见,子孙递归处理;
 * - 不在任何组里的节点(孤点)与可见根全部保留,不丢数据。
 */
export function groupAndCollapse(
  nodes: CoverageGraphNode[],
  edges: LayoutEdge[],
  collapsed: ReadonlySet<string>,
): { layoutNodes: LayoutNode[]; layoutEdges: LayoutEdge[] } {
  const byKey = new Map(nodes.map((x) => [x.key, x]));
  const parentOf = new Map<string, string>();
  const childrenOf = new Map<string, string[]>();
  for (const e of edges) {
    if (!byKey.has(e.src) || !byKey.has(e.dst)) continue;
    if (!parentOf.has(e.src)) parentOf.set(e.src, e.dst);
    const arr = childrenOf.get(e.dst);
    if (arr) arr.push(e.src);
    else childrenOf.set(e.dst, [e.src]);
  }

  const visible = new Set<string>();
  const foldCover = new Map<string, string>(); // 隐藏成员 key → 所属折叠节点 key
  const foldNodes: FoldLayoutNode[] = [];
  const queue = nodes.filter((x) => !parentOf.has(x.key)).map((x) => x.key);

  for (let qi = 0; qi < queue.length; qi++) {
    const parentKey = queue[qi];
    if (visible.has(parentKey)) continue; // 多父边可能重复入队
    visible.add(parentKey);
    const parent = byKey.get(parentKey);
    if (!parent) continue;

    // 孩子按 kind 分组(已被其它父可见/已折叠的跳过)
    const groups = new Map<CoverageKind, CoverageGraphNode[]>();
    for (const ck of childrenOf.get(parentKey) ?? []) {
      if (visible.has(ck) || foldCover.has(ck)) continue;
      const cn = byKey.get(ck);
      if (!cn) continue;
      const g = groups.get(cn.kind);
      if (g) g.push(cn);
      else groups.set(cn.kind, [cn]);
    }
    for (const [kind, members] of groups) {
      const groupKey = groupKeyOf(parentKey, kind);
      if (collapsed.has(groupKey)) {
        // 级联收集整棵子树(含孙代)并藏进一个折叠节点
        const fKey = foldKeyOfGroup(groupKey);
        const hidden: CoverageGraphNode[] = [];
        const stack = [...members];
        while (stack.length > 0) {
          const cur = stack.pop();
          if (!cur || foldCover.has(cur.key)) continue;
          foldCover.set(cur.key, fKey);
          hidden.push(cur);
          for (const gc of childrenOf.get(cur.key) ?? []) {
            const gn = byKey.get(gc);
            if (gn && !foldCover.has(gn.key)) stack.push(gn);
          }
        }
        hidden.sort(sortMembers);
        foldNodes.push({
          fold: true,
          key: fKey,
          groupKey,
          parentKey,
          kind,
          zone: computeZone(parent),
          hidden,
        });
      } else {
        for (const c of members) queue.push(c.key);
      }
    }
  }

  // 兜底:环/孤岛节点(有父边但父链成环,永远进不了 BFS 队列)既不可见也未被折叠收编,
  // 直接可见化,避免异常数据静默丢节点(正常包含森林不会走到这里)
  for (const x of nodes) {
    if (!visible.has(x.key) && !foldCover.has(x.key)) visible.add(x.key);
  }

  const layoutNodes: LayoutNode[] = nodes
    .filter((x) => visible.has(x.key))
    .map((x) => ({ fold: false, key: x.key, kind: x.kind, zone: computeZone(x), node: x }));

  // 边并入:隐藏端点重定向到其折叠节点;重定向后自环(组内边)与重复边丢弃。
  const remap = (key: string) => foldCover.get(key) ?? key;
  const layoutEdges: LayoutEdge[] = [];
  const edgeIndex = new Map<string, number>();
  const pushEdge = (src: string, dst: string, rel?: string) => {
    if (src === dst) return;
    const pair = `${src}\u0000${dst}`;
    const prev = edgeIndex.get(pair);
    if (prev !== undefined) {
      // Prefer a reachability/trust edge over a plain containment edge for the
      // same endpoint pair, so `rel` is never silently dropped.
      if (rel && !layoutEdges[prev].rel) layoutEdges[prev] = { src, dst, rel };
      return;
    }
    edgeIndex.set(pair, layoutEdges.length);
    const edge: LayoutEdge = { src, dst };
    if (rel) edge.rel = rel;
    layoutEdges.push(edge);
  };
  for (const e of edges) {
    if (!byKey.has(e.src) || !byKey.has(e.dst)) continue;
    pushEdge(remap(e.src), remap(e.dst), e.rel);
  }
  // 兜底:折叠节点必须有指向父的边(成员可能没有孩子→父边时保持组挂在父下)
  for (const f of foldNodes) pushEdge(f.key, f.parentKey);

  return { layoutNodes: [...layoutNodes, ...foldNodes], layoutEdges };
}

/**
 * 默认折叠:孩子数超过 threshold 的 kind 组(按全部父节点统计)默认收起,
 * 与上游「每组默认展示 12 个」的阈值语义对应;返回新 Set,不改入参。
 */
export function defaultCollapsed(nodes: CoverageGraphNode[], edges: LayoutEdge[], threshold = 12): Set<string> {
  const byKey = new Set(nodes.map((x) => x.key));
  const kindOf = new Map(nodes.map((x) => [x.key, x.kind]));
  const counts = new Map<string, number>();
  for (const e of edges) {
    if (!byKey.has(e.src) || !byKey.has(e.dst)) continue;
    const kind = kindOf.get(e.src);
    if (!kind) continue;
    const gk = groupKeyOf(e.dst, kind);
    counts.set(gk, (counts.get(gk) ?? 0) + 1);
  }
  const out = new Set<string>();
  for (const [gk, count] of counts) if (count > threshold) out.add(gk);
  return out;
}

// ---------------------------------------------------------------------------
// 分区坐标:三列(internet/boundary/internal),列内按 kind 梯次 + 栅格排布。
// ---------------------------------------------------------------------------

const KIND_RANK: Record<CoverageKind, number> = {
  company: 0,
  root_domain: 1,
  subdomain: 2,
  ip: 3,
  service: 4,
  app: 5,
  endpoint: 6,
  segment: 7,
  pivot: 8,
};

/** 分区世界高(背景列高度随最大列行数伸缩)。 */
export function zoneWorldHeight(nodes: LayoutNode[]): number {
  const counts: Record<Zone, number> = { internet: 0, boundary: 0, internal: 0 };
  for (const x of nodes) counts[x.zone] += 1;
  const rows = Math.max(Math.ceil(counts.internet / 2), Math.ceil(counts.boundary / 2), Math.ceil(counts.internal / 2), 1);
  return Math.max(760, rows * 78 + 120);
}

/**
 * 确定性分区坐标:zone 定列(ZONE_X),列内按 kind 梯次 + label 排序,
 * ≤8 个单列、更多则双列栅格;y 在世界高内均匀分布。全部节点必有坐标。
 */
export function assignZonePositions(nodes: LayoutNode[]): Map<string, { x: number; y: number }> {
  const height = zoneWorldHeight(nodes);
  const positions = new Map<string, { x: number; y: number }>();
  for (const zone of ZONES) {
    const items = nodes
      .filter((x) => x.zone === zone)
      .sort((a, b) => {
        const ak = a.fold ? "fold" : a.kind;
        const bk = b.fold ? "fold" : b.kind;
        return (
          KIND_RANK[a.fold ? "endpoint" : a.kind] - KIND_RANK[b.fold ? "endpoint" : b.kind] ||
          ak.localeCompare(bk) ||
          (a.fold ? a.key : a.node.label || a.key).localeCompare(b.fold ? b.key : b.node.label || b.key)
        );
      });
    const place = (index: number, total: number) => {
      const columns = total <= 8 ? 1 : 2;
      const column = index % columns;
      const row = Math.floor(index / columns);
      const rows = Math.ceil(total / columns);
      const spread = columns === 1 ? 0 : 105;
      positions.set(items[index].key, {
        x: ZONE_X[zone] + (column === 0 ? -spread : spread),
        y: 90 + ((row + 1) * (height - 150)) / (rows + 1),
      });
    };
    items.forEach((_, index) => place(index, items.length));
  }
  return positions;
}
