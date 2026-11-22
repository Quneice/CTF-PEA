import { useEffect, useMemo } from 'react';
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
} from '@xyflow/react';
import {
  Bug,
  Compass,
  Flag,
  FlaskConical,
  Layers,
  Lightbulb,
  Target,
  type LucideIcon,
} from 'lucide-react';
import { KIND_META, REL_COLOR, REL_LABEL, layoutGraph, viewKind } from '@/lib/graphLayout';
import type { ExploreEdge, ExploreKind, ExploreNode, ExploreRel } from '@/lib/types';

// 探索链路图画布(语义对照 up:web/src/components/exploration-graph.tsx,React Flow v13 API):
// - 八类节点着色/图标 + rel 五色边;MiniMap/Background/Controls + 图例;
// - 只读画布:可缩放拖拽,禁连线/重连/键盘删除;
// - 节点点击回调 onNodeSelect 由调用方开 Drawer 详情(详情内容由调用方提供,Task 14 复用同签名);
// - 布局走 lib/graphLayout(按 kind 分层 y、BFS 层内序 x);用户拖过的位置在数据刷新后保留。

/** payload 摘要字段:按 kind 取 JSON 关键字段(上游 summaryFields 同语义)。 */
const SUMMARY_FIELDS: Record<ExploreKind, string[]> = {
  task: ['summary', 'description'],
  begin: ['summary', 'description'],
  goal: ['text'],
  hint: [],
  intent: ['summary'],
  fact: ['summary'],
  finding: ['name', 'summary'],
  digest: ['body'],
};

/** 从 payload(JSON)取该 kind 的关键字段做摘要;非 JSON 原样返回。供节点卡片与详情 Drawer 共用。 */
export function nodeSummary(node: ExploreNode): string {
  const raw = node.payload ?? '';
  const fields = SUMMARY_FIELDS[viewKind(node)] ?? [];
  if (fields.length && raw.trim()) {
    try {
      const obj: unknown = JSON.parse(raw);
      if (obj && typeof obj === 'object') {
        for (const f of fields) {
          const v = (obj as Record<string, unknown>)[f];
          if (typeof v === 'string' && v.trim()) return v;
        }
      }
    } catch {
      /* 非 JSON:原样显示 */
    }
  }
  return raw;
}

const KIND_ICONS: Record<ExploreKind, LucideIcon> = {
  task: Flag,
  begin: Flag,
  goal: Target,
  intent: Compass,
  fact: FlaskConical,
  finding: Bug,
  hint: Lightbulb,
  digest: Layers,
};

/** kind → 图标底色(上游 typeMeta iconBg 语义对照)。 */
const KIND_ICON_BG: Record<ExploreKind, string> = {
  task: 'bg-slate-500',
  begin: 'bg-slate-500',
  goal: 'bg-emerald-500',
  intent: 'bg-blue-500',
  fact: 'bg-amber-500',
  finding: 'bg-rose-500',
  hint: 'bg-violet-500',
  digest: 'bg-teal-500',
};

/** 优先级徽标配色:≥8 红 / ≥5 琥珀 / 其余灰(上游 prioTone 同语义)。 */
function prioClass(p: number): string {
  return p >= 8
    ? 'bg-red-500/10 text-red-600 dark:text-red-400'
    : p >= 5
      ? 'bg-amber-500/10 text-amber-600 dark:text-amber-400'
      : 'bg-slate-500/10 text-slate-600 dark:text-slate-300';
}

type ExploreNodeData = { node: ExploreNode };
type ExploreRFNode = RFNode<ExploreNodeData, 'explore'>;

/** 自定义节点卡片:Dify 风格 —— 图标 + 类型名 + 摘要 + 状态/优先级/#id。 */
function ExploreNodeCard({ data, selected }: NodeProps<ExploreRFNode>) {
  const n = data.node;
  const kind = viewKind(n);
  const meta = KIND_META[kind];
  const Icon = KIND_ICONS[kind];
  const showState = n.kind === 'goal' || n.kind === 'intent';
  const showPriority = showState && n.priority > 0;
  const isLive = !n.inherited && n.kind === 'intent' && n.state === 'running';

  return (
    <div
      className={`w-60 cursor-pointer rounded-2xl border-2 transition-colors ${
        selected ? 'border-emerald-500' : isLive ? 'border-blue-400/70' : 'border-transparent'
      }`}
    >
      <div className="group relative rounded-[14px] border border-black/[0.06] bg-white shadow-sm transition-shadow hover:shadow-lg dark:border-white/10 dark:bg-neutral-900">
        <Handle
          type="target"
          position={Position.Left}
          className="!size-2 !rounded-full !border-2 !border-neutral-300 !bg-white opacity-0 transition-opacity group-hover:opacity-100 dark:!border-neutral-600 dark:!bg-neutral-800"
        />
        <div className="flex items-center gap-2 px-3 pt-3 pb-1.5">
          <span className={`flex size-6 shrink-0 items-center justify-center rounded-lg shadow-sm ${KIND_ICON_BG[kind]}`}>
            <Icon className="size-3.5 text-white" />
          </span>
          <span className="grow truncate text-[13px] font-semibold text-neutral-700 dark:text-neutral-100">
            {meta.label}
          </span>
          {isLive && (
            <span className="relative flex size-2 shrink-0" title="运行中">
              <span className="absolute inline-flex size-full animate-ping rounded-full bg-blue-400 opacity-70" />
              <span className="relative inline-flex size-2 rounded-full bg-blue-500" />
            </span>
          )}
          {showPriority && (
            <span className={`shrink-0 rounded-md px-1.5 py-0.5 text-[10px] font-semibold tabular-nums ${prioClass(n.priority)}`}>
              P{n.priority}
            </span>
          )}
        </div>
        <div className="line-clamp-3 px-3 pb-2 text-left text-[13px] leading-snug text-neutral-500 dark:text-neutral-400">
          {nodeSummary(n) || meta.label}
        </div>
        <div className="flex items-center justify-between gap-2 px-3 pb-2.5">
          {n.inherited && n.sourceTaskId ? (
            <span
              className="max-w-32 truncate rounded-md border border-slate-300 px-1.5 py-0.5 text-[10px] text-slate-500 dark:border-slate-600 dark:text-slate-400"
              title={`继承自任务 #${n.sourceTaskId}`}
            >
              继承 #{n.sourceTaskId}
            </span>
          ) : showState ? (
            <span className="rounded-full bg-slate-100 px-1.5 py-0 text-[10px] text-slate-600 dark:bg-slate-800 dark:text-slate-300">
              {n.state}
            </span>
          ) : (
            <span className="text-[10px] text-neutral-400 dark:text-neutral-500">{meta.label}</span>
          )}
          <span className="shrink-0 font-mono text-[10px] text-neutral-400 dark:text-neutral-500">#{n.id}</span>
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

const nodeTypes = { explore: ExploreNodeCard };

interface ExplorationGraphProps {
  nodes: ExploreNode[];
  edges: ExploreEdge[];
  /** 节点点击回调(上游开 Sheet 详情;桌面版由调用方开 Drawer,详情内容由调用方提供)。 */
  onNodeSelect?: (node: ExploreNode) => void;
  /** 画布容器高度(CSS height 值);缺省 72vh。 */
  height?: string;
  emptyHint?: string;
}

function ExplorationGraphInner({ nodes, edges, onNodeSelect, height = '72vh', emptyHint }: ExplorationGraphProps) {
  const [rfNodes, setRfNodes, onNodesChange] = useNodesState<ExploreRFNode>([]);
  const [rfEdges, setRfEdges] = useEdgesState<RFEdge>([]);

  const isEmpty = nodes.length === 0;

  // 数据变化 → 重建画布节点/边(布局纯函数确定性给位;用户拖过的位置经 prevPos 保留,轮询不跳位)
  useEffect(() => {
    if (nodes.length === 0) {
      setRfNodes([]);
      setRfEdges([]);
      return;
    }
    const { positions, edges: cleanEdges } = layoutGraph(nodes, edges);
    const liveTargets = new Set(
      nodes.filter((n) => !n.inherited && n.kind === 'intent' && n.state === 'running').map((n) => n.id),
    );
    setRfNodes((prev) => {
      const prevPos = new Map(prev.map((p) => [p.id, p.position]));
      return nodes.map((n) => ({
        id: n.id,
        type: 'explore' as const,
        position: prevPos.get(n.id) ?? positions.get(n.id) ?? { x: 0, y: 0 },
        data: { node: n },
        sourcePosition: Position.Right,
        targetPosition: Position.Left,
      }));
    });
    setRfEdges(
      cleanEdges.map((e, i) => {
        const color = REL_COLOR[e.rel];
        const animated = liveTargets.has(e.dst);
        return {
          id: `e${i}-${e.src}-${e.dst}`,
          source: e.src,
          target: e.dst,
          label: REL_LABEL[e.rel] ?? e.rel,
          animated,
          labelShowBg: false,
          labelStyle: { fontSize: 10, fontWeight: 600, fill: color },
          style: { stroke: color, strokeWidth: 2, strokeOpacity: animated ? 0.9 : 0.55 },
          markerEnd: { type: MarkerType.ArrowClosed, color, width: 14, height: 14 },
        } satisfies RFEdge;
      }),
    );
  }, [nodes, edges, setRfNodes, setRfEdges]);

  const legendKinds = useMemo(() => Object.keys(KIND_META) as ExploreKind[], []);
  const legendRels = useMemo(() => Object.keys(REL_COLOR) as ExploreRel[], []);

  return (
    <div className="h-full w-full overflow-hidden rounded-xl" style={{ height }}>
      <ReactFlowProvider>
        <ReactFlow
          nodes={rfNodes}
          edges={rfEdges}
          onNodesChange={onNodesChange}
          onNodeClick={(_, node) => onNodeSelect?.((node.data as ExploreNodeData).node)}
          nodeTypes={nodeTypes}
          // 只读:可缩放/拖拽,禁连线、禁重连、禁键盘删除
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
          <Background
            variant={BackgroundVariant.Dots}
            gap={16}
            size={1}
            className="text-neutral-400/50 dark:text-neutral-700/60"
          />
          <Controls showInteractive={false} position="bottom-left" />
          <MiniMap
            pannable
            zoomable
            position="bottom-right"
            className="!rounded-lg !border !shadow-sm"
            maskColor="rgb(148 163 184 / 0.18)"
            nodeColor={(node) => {
              const data = node.data as ExploreNodeData | undefined;
              return data?.node ? KIND_META[viewKind(data.node)].hex : '#94a3b8';
            }}
            nodeStrokeWidth={0}
            nodeBorderRadius={4}
          />
          <Panel position="top-left">
            <div className="flex max-w-64 flex-col gap-2 rounded-lg border border-slate-200 bg-white/95 p-3 text-xs shadow-sm backdrop-blur dark:border-slate-800 dark:bg-slate-900/95">
              {isEmpty && <span className="text-slate-400 dark:text-slate-500">{emptyHint ?? '暂无探索链路'}</span>}
              <div className="flex flex-wrap gap-x-3 gap-y-1.5">
                {legendKinds.map((k) => {
                  const Icon = KIND_ICONS[k];
                  return (
                    <span key={k} className="inline-flex items-center gap-1.5 text-slate-700 dark:text-slate-200">
                      <span className={`flex size-4 items-center justify-center rounded ${KIND_ICON_BG[k]}`}>
                        <Icon className="size-2.5 text-white" />
                      </span>
                      {KIND_META[k].label}
                    </span>
                  );
                })}
              </div>
              <div className="flex flex-wrap gap-x-3 gap-y-1.5 border-t border-slate-200 pt-2 dark:border-slate-800">
                {legendRels.map((rel) => (
                  <span key={rel} className="inline-flex items-center gap-1.5 text-slate-500 dark:text-slate-400">
                    <span className="h-0.5 w-4 rounded-full" style={{ backgroundColor: REL_COLOR[rel] }} />
                    {REL_LABEL[rel]}
                  </span>
                ))}
              </div>
            </div>
          </Panel>
        </ReactFlow>
      </ReactFlowProvider>
    </div>
  );
}

/**
 * 探索链路图画布(Task 7 graph tab / Task 14 findings lineage 共用签名)。
 * React Flow v13(@xyflow/react)静态引入;CSS 由 index.css 全局 @import。
 */
export default function ExplorationGraph(props: ExplorationGraphProps) {
  return <ExplorationGraphInner {...props} />;
}
