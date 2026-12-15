import { useEffect, useMemo } from "react";
import {
  Background,
  BackgroundVariant,
  Controls,
  Handle,
  MarkerType,
  MiniMap,
  Panel,
  Position,
  ReactFlow,
  ReactFlowProvider,
  useEdgesState,
  useNodesState,
  type Edge as RFEdge,
  type Node as RFNode,
  type NodeProps,
} from "@xyflow/react";
import { Bug, Globe2, Network, Route, Server, type LucideIcon } from "lucide-react";
import { layoutAttackGraph } from "@/lib/attackGraphLayout";
import {
  ATTACK_KINDS,
  ATTACK_RELS,
  type AttackGraphEdge,
  type AttackGraphKind,
  type AttackGraphNode,
  type AttackGraphRel,
} from "@/lib/attackGraphTypes";

const KIND_META: Record<AttackGraphKind, { label: string; icon: LucideIcon; bg: string; hex: string }> = {
  external: { label: "外部入口", icon: Globe2, bg: "bg-slate-600", hex: "#475569" },
  asset: { label: "目标资产", icon: Server, bg: "bg-sky-600", hex: "#0284c7" },
  segment: { label: "网络分段", icon: Network, bg: "bg-emerald-600", hex: "#059669" },
  pivot: { label: "跳板/隧道", icon: Route, bg: "bg-violet-600", hex: "#7c3aed" },
  finding: { label: "漏洞", icon: Bug, bg: "bg-rose-600", hex: "#e11d48" },
};

const REL_META: Record<AttackGraphRel, { label: string; color: string; dashed?: boolean }> = {
  entry: { label: "入口", color: "#475569" },
  reaches: { label: "可达", color: "#f59e0b" },
  via: { label: "经跳板", color: "#7c3aed" },
  trusts: { label: "信任", color: "#0ea5e9" },
  contains: { label: "包含", color: "#059669", dashed: true },
  has_finding: { label: "漏洞", color: "#e11d48", dashed: true },
};

const SEVERITY_CLASS: Record<string, string> = {
  critical: "bg-rose-500/15 text-rose-700 dark:text-rose-300",
  high: "bg-orange-500/15 text-orange-700 dark:text-orange-300",
  medium: "bg-amber-500/15 text-amber-700 dark:text-amber-300",
  low: "bg-slate-500/15 text-slate-600 dark:text-slate-300",
};

type AttackNodeData = { node: AttackGraphNode };
type AttackRFNode = RFNode<AttackNodeData, "attack">;

function AttackNodeCard({ data, selected }: NodeProps<AttackRFNode>) {
  const n = data.node;
  const meta = KIND_META[n.kind];
  const Icon = meta.icon;
  return (
    <div
      className={`w-64 cursor-pointer rounded-2xl border-2 transition-colors ${
        selected ? "border-emerald-500" : "border-transparent"
      }`}
    >
      <div className="group relative rounded-[14px] border border-black/[0.06] bg-white shadow-sm transition-shadow hover:shadow-lg dark:border-white/10 dark:bg-neutral-900">
        <Handle
          type="target"
          position={Position.Left}
          className="!size-2 !rounded-full !border-2 !border-neutral-300 !bg-white opacity-0 transition-opacity group-hover:opacity-100 dark:!border-neutral-600 dark:!bg-neutral-800"
        />
        <div className="flex items-center gap-2 px-3 pt-3 pb-1.5">
          <span className={`flex size-6 shrink-0 items-center justify-center rounded-lg shadow-sm ${meta.bg}`}>
            <Icon className="size-3.5 text-white" />
          </span>
          <span className="grow truncate text-[13px] font-semibold text-neutral-700 dark:text-neutral-100">
            {n.label || meta.label}
          </span>
          <span className="shrink-0 rounded-md bg-slate-500/10 px-1.5 py-0.5 text-[10px] text-slate-600 dark:text-slate-300">
            {meta.label}
          </span>
        </div>
        {n.sublabel && (
          <div className="line-clamp-2 px-3 pb-2 text-left text-[12px] leading-snug text-neutral-500 dark:text-neutral-400">
            {n.sublabel}
          </div>
        )}
        <div className="flex flex-wrap items-center gap-1 px-3 pb-2.5">
          {n.networkPosition && n.networkPosition !== "unknown" && (
            <span className="rounded-full bg-slate-500/10 px-1.5 py-0.5 text-[10px] text-slate-600 dark:text-slate-300">
              {n.networkPosition}
            </span>
          )}
          {n.accessKind && (
            <span className="rounded-full bg-emerald-500/10 px-1.5 py-0.5 text-[10px] text-emerald-700 dark:text-emerald-300">
              {n.accessKind}
              {n.accessPrivilege ? `/${n.accessPrivilege}` : ""}
            </span>
          )}
          {(n.findingCount ?? 0) > 0 && (
            <span className="rounded-full bg-rose-500/10 px-1.5 py-0.5 text-[10px] text-rose-700 dark:text-rose-300">
              {n.findingCount} 漏洞
            </span>
          )}
          {n.severity && (
            <span className={`rounded-full px-1.5 py-0.5 text-[10px] ${SEVERITY_CLASS[n.severity] ?? SEVERITY_CLASS.low}`}>
              {n.severity}
            </span>
          )}
        </div>
        <Handle
          type="source"
          position={Position.Right}
          className="!size-2 !rounded-full !border-2 !border-neutral-300 !bg-white opacity-0 transition-opacity group-hover:opacity-100 dark:!border-neutral-600 dark:!bg-neutral-800"
        />
      </div>
    </div>
  );
}

const nodeTypes = { attack: AttackNodeCard };

interface AttackPathGraphProps {
  nodes: AttackGraphNode[];
  edges: AttackGraphEdge[];
  onNodeSelect?: (node: AttackGraphNode) => void;
  height?: string;
}

function AttackPathGraphInner({ nodes, edges, onNodeSelect, height = "68vh" }: AttackPathGraphProps) {
  const [rfNodes, setRfNodes, onNodesChange] = useNodesState<AttackRFNode>([]);
  const [rfEdges, setRfEdges] = useEdgesState<RFEdge>([]);

  useEffect(() => {
    if (nodes.length === 0) {
      setRfNodes([]);
      setRfEdges([]);
      return;
    }
    const { positions, edges: cleanEdges } = layoutAttackGraph(nodes, edges);
    setRfNodes((prev) => {
      const prevPos = new Map(prev.map((p) => [p.id, p.position]));
      return nodes.map((n) => ({
        id: n.id,
        type: "attack" as const,
        position: prevPos.get(n.id) ?? positions.get(n.id) ?? { x: 0, y: 0 },
        data: { node: n },
        sourcePosition: Position.Right,
        targetPosition: Position.Left,
      }));
    });
    setRfEdges(
      cleanEdges.map((e, i) => {
        const meta = REL_META[e.rel];
        return {
          id: `ae${i}-${e.src}-${e.rel}-${e.dst}`,
          source: e.src,
          target: e.dst,
          label: meta.label,
          labelShowBg: false,
          labelStyle: { fontSize: 10, fontWeight: 600, fill: meta.color },
          style: {
            stroke: meta.color,
            strokeWidth: 2,
            strokeOpacity: 0.7,
            strokeDasharray: meta.dashed ? "5 4" : undefined,
          },
          markerEnd: { type: MarkerType.ArrowClosed, color: meta.color, width: 14, height: 14 },
        } satisfies RFEdge;
      }),
    );
  }, [nodes, edges, setRfNodes, setRfEdges]);

  const legend = useMemo(
    () => (
      <div className="rounded-lg border border-slate-200 bg-white/95 px-2 py-1.5 text-[10px] shadow-sm dark:border-slate-700 dark:bg-neutral-900/95">
        <div className="flex flex-wrap gap-2">
          {ATTACK_KINDS.map((k) => (
            <span key={k} className="inline-flex items-center gap-1 text-slate-600 dark:text-slate-300">
              <span className="size-2 rounded-full" style={{ background: KIND_META[k].hex }} />
              {KIND_META[k].label}
            </span>
          ))}
        </div>
        <div className="mt-1 flex flex-wrap gap-2 border-t border-slate-200 pt-1 dark:border-slate-700">
          {ATTACK_RELS.map((r) => (
            <span key={r} className="inline-flex items-center gap-1 text-slate-500 dark:text-slate-400">
              <span className="inline-block h-0.5 w-4" style={{ background: REL_META[r].color }} />
              {REL_META[r].label}
            </span>
          ))}
        </div>
      </div>
    ),
    [],
  );

  return (
    <div className="h-full w-full overflow-hidden rounded-xl" style={{ height }}>
      <ReactFlowProvider>
        <ReactFlow
          nodes={rfNodes}
          edges={rfEdges}
          onNodesChange={onNodesChange}
          onNodeClick={(_, node) => onNodeSelect?.((node.data as AttackNodeData).node)}
          nodeTypes={nodeTypes}
          nodesConnectable={false}
          edgesFocusable={false}
          edgesReconnectable={false}
          deleteKeyCode={null}
          fitView
          fitViewOptions={{ padding: 0.2 }}
          proOptions={{ hideAttribution: true }}
          onlyRenderVisibleElements
          minZoom={0.1}
          className="!bg-[#f0f2f7] dark:!bg-neutral-950"
        >
          <Background variant={BackgroundVariant.Dots} gap={18} size={1} color="#cbd5e1" />
          <Controls showInteractive={false} />
          <MiniMap
            nodeColor={(n) => KIND_META[(n.data as AttackNodeData).node.kind]?.hex ?? "#94a3b8"}
            pannable
            zoomable
            className="!bg-white/80 dark:!bg-neutral-900/80"
          />
          <Panel position="top-left">{legend}</Panel>
        </ReactFlow>
      </ReactFlowProvider>
    </div>
  );
}

/** 攻击路径画布:只读,节点点击交给调用方开详情。 */
export default function AttackPathGraph(props: AttackPathGraphProps) {
  if (props.nodes.length === 0) {
    return (
      <div className="flex h-72 items-center justify-center rounded-xl border border-dashed border-slate-300 text-sm text-slate-400 dark:border-slate-700">
        暂无攻击路径数据
      </div>
    );
  }
  return <AttackPathGraphInner {...props} />;
}
