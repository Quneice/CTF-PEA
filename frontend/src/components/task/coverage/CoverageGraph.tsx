import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { Graph as G6Graph } from "@antv/g6";
import {
  assignZonePositions,
  COVERAGE_KIND_META,
  databaseEngine,
  groupAndCollapse,
  zoneWorldHeight,
  ZONES,
  type CoverageKind,
  type FoldLayoutNode,
  type LayoutNode,
  type Zone,
} from "@/lib/coverageLayout";
import type { CoverageGraphNode } from "@/lib/types";
import { useCoverageStore } from "@/stores/useCoverageStore";

// 覆盖图 G6 v5 画布(上游语义对照 up:…/coverage-graph-tab.tsx,不抄代码):
// - 运行时 await import("@antv/g6") 缩小首屏,vite 自动拆独立 chunk;
// - behaviors: drag-element / drag-canvas / zoom-canvas;
// - 布局:分区三列(internet/boundary/internal,坐标由 lib/coverageLayout 纯函数给出),
//   kind 分组折叠产生的折叠节点以三点圆片呈现,点击开折叠抽屉;
// - 边是 child→parent 包含,渲染时反转为 父→子 出箭头(入口到资产的阅读方向)。

/** 节点 icon:内嵌 lucide 路径转 data URI(白色描边,实色底清晰;避免 react-dom/server 依赖)。 */
function svgUri(inner: string, filled = false): string {
  const attrs = filled
    ? 'fill="#fff" stroke="none"'
    : 'fill="none" stroke="#fff" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"';
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" ${attrs}>${inner}</svg>`;
  return `data:image/svg+xml,${encodeURIComponent(svg)}`;
}

const KIND_ICON: Record<CoverageKind, string> = {
  company: svgUri(
    '<path d="M10 12h4"/><path d="M10 8h4"/><path d="M14 21v-3a2 2 0 0 0-4 0v3"/><path d="M6 10H4a2 2 0 0 0-2 2v7a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2V9a2 2 0 0 0-2-2h-2"/><path d="M6 21V5a2 2 0 0 1 2-2h8a2 2 0 0 1 2 2v16"/>',
  ),
  root_domain: svgUri(
    '<circle cx="12" cy="12" r="10"/><path d="M12 2a14.5 14.5 0 0 0 0 20 14.5 14.5 0 0 0 0-20"/><path d="M2 12h20"/>',
  ),
  subdomain: svgUri(
    '<path d="m10.586 5.414-5.172 5.172"/><path d="m18.586 13.414-5.172 5.172"/><path d="M6 12h12"/><circle cx="12" cy="20" r="2"/><circle cx="12" cy="4" r="2"/><circle cx="20" cy="12" r="2"/><circle cx="4" cy="12" r="2"/>',
  ),
  ip: svgUri(
    '<rect width="20" height="8" x="2" y="2" rx="2" ry="2"/><rect width="20" height="8" x="2" y="14" rx="2" ry="2"/><line x1="6" x2="6.01" y1="6" y2="6"/><line x1="6" x2="6.01" y1="18" y2="18"/>',
  ),
  service: svgUri(
    '<path d="M16.247 7.761a6 6 0 0 1 0 8.478"/><path d="M19.075 4.933a10 10 0 0 1 0 14.134"/><path d="M4.925 19.067a10 10 0 0 1 0-14.134"/><path d="M7.753 16.239a6 6 0 0 1 0-8.478"/><circle cx="12" cy="12" r="2"/>',
  ),
  app: svgUri('<rect x="2" y="4" width="20" height="16" rx="2"/><path d="M10 4v4"/><path d="M2 8h20"/><path d="M6 4v4"/>'),
  endpoint: svgUri(
    '<path d="M9 17H7A5 5 0 0 1 7 7h2"/><path d="M15 7h2a5 5 0 1 1 0 10h-2"/><line x1="8" x2="16" y1="12" y2="12"/>',
  ),
  segment: svgUri(
    '<rect x="16" y="16" width="6" height="6" rx="1"/><rect x="2" y="16" width="6" height="6" rx="1"/><rect x="9" y="2" width="6" height="6" rx="1"/><path d="M5 16v-3a1 1 0 0 1 1-1h12a1 1 0 0 1 1 1v3"/><path d="M12 12V8"/>',
  ),
  pivot: svgUri(
    '<line x1="6" x2="6" y1="3" y2="15"/><circle cx="18" cy="6" r="3"/><circle cx="6" cy="18" r="3"/><path d="M18 9a9 9 0 0 1-9 9"/>',
  ),
};

const DATABASE_ICON: Record<string, string> = {
  mysql: svgUri('<text x="12" y="15" text-anchor="middle" font-size="8" font-weight="700">MY</text>', true),
  sqlserver: svgUri('<text x="12" y="15" text-anchor="middle" font-size="7" font-weight="700">MS</text>', true),
  postgres: svgUri('<text x="12" y="15" text-anchor="middle" font-size="7" font-weight="700">PG</text>', true),
  redis: svgUri('<text x="12" y="15" text-anchor="middle" font-size="8" font-weight="700">RD</text>', true),
  database: svgUri(
    '<ellipse cx="12" cy="6" rx="7" ry="3"/><path d="M5 6v9c0 1.7 3.1 3 7 3s7-1.3 7-3V6"/><path d="M5 10c0 1.7 3.1 3 7 3s7-1.3 7-3"/>',
  ),
};

const FOLD_ICON = svgUri(
  '<circle cx="5" cy="12" r="1.6"/><circle cx="12" cy="12" r="1.6"/><circle cx="19" cy="12" r="1.6"/>',
  true,
);

type G6NodeDatum = {
  id: string;
  kind: CoverageKind;
  fold: boolean;
  tested: boolean;
  inScope: boolean;
  active: boolean;
  size: number;
  lbl: string;
  iconSrc: string;
  onlineStatus?: string;
  activityLevel?: string;
  // G6 v5 从 style.x/style.y 读初始坐标;只放 datum 顶层会让所有节点挤在原点
  style: { x: number; y: number };
};

type G6EdgeDatum = { source: string; target: string; active: boolean; rel?: string };

const nd = (d: unknown) => d as G6NodeDatum;
const ed = (d: unknown) => d as G6EdgeDatum;

function trunc(s: string, n = 26): string {
  return s.length > n ? `${s.slice(0, n - 1)}…` : s;
}

/** 图内节点文案:服务显示 host:port(数据库加引擎前缀),endpoint 显示 path。 */
function graphLabel(node: CoverageGraphNode): string {
  if (node.kind === "service") {
    const engine = databaseEngine(node);
    const host = node.domain || node.ip || node.label;
    const base = `${host}${node.port ? `:${node.port}` : ""}`;
    return engine ? `${engine.toUpperCase()} · ${base}` : base;
  }
  if (node.kind === "endpoint" && node.url) {
    try {
      return new URL(node.url).pathname || "/";
    } catch {
      /* 非法 URL:回退完整 label */
    }
  }
  return node.label;
}

// 已测=kind 实色;范围内未测=中灰;范围外/折叠=浅灰+虚线;命中链路=emerald 描边。
function nodeFill(d: G6NodeDatum): string {
  if (d.fold) return "#f1f5f9";
  if (!d.inScope) return "#e2e8f0";
  if (d.onlineStatus === "offline") return "#ef4444";
  if (d.tested) return COVERAGE_KIND_META[d.kind].hex;
  return "#94a3b8";
}

function nodeStroke(d: G6NodeDatum): string {
  if (d.active) return "#0f766e";
  if (d.fold || !d.inScope) return "#94a3b8";
  if (d.activityLevel === "high") return "#059669";
  if (d.activityLevel === "medium") return "#d97706";
  if (d.activityLevel === "low") return "#64748b";
  if (d.tested) return "#0f766e";
  return "#64748b";
}

interface CoverageGraphProps {
  onNodeClick: (node: CoverageGraphNode, lineage: string[]) => void;
  onFoldClick: (fold: FoldLayoutNode) => void;
}

export default function CoverageGraph({ onNodeClick, onFoldClick }: CoverageGraphProps) {
  const nodes = useCoverageStore((s) => s.nodes);
  const edges = useCoverageStore((s) => s.edges);
  const collapsed = useCoverageStore((s) => s.collapsed);

  const [activePath, setActivePath] = useState<string[]>([]);
  const [viewport, setViewport] = useState<{ zoom: number; position: [number, number] }>({ zoom: 1, position: [0, 0] });

  const containerRef = useRef<HTMLDivElement>(null);
  const graphRef = useRef<G6Graph | null>(null);
  // G6 事件回调闭包外读:最新的 key→布局节点 映射、child→parent 与激活链路、点击回调
  const renderMapRef = useRef<Map<string, LayoutNode>>(new Map());
  const parentsRef = useRef<Map<string, string>>(new Map());
  const gDataRef = useRef<{ nodes: G6NodeDatum[]; edges: G6EdgeDatum[] }>({ nodes: [], edges: [] });
  const clicksRef = useRef({ onNodeClick, onFoldClick });
  clicksRef.current = { onNodeClick, onFoldClick };

  const layout = useMemo(() => groupAndCollapse(nodes, edges, collapsed), [nodes, edges, collapsed]);
  const positions = useMemo(() => assignZonePositions(layout.layoutNodes), [layout]);
  const worldHeight = useMemo(() => zoneWorldHeight(layout.layoutNodes), [layout]);
  const zoneCounts = useMemo(() => {
    const counts: Record<Zone, number> = { internet: 0, boundary: 0, internal: 0 };
    for (const x of layout.layoutNodes) counts[x.zone] += 1;
    return counts;
  }, [layout]);

  // key → 布局节点(事件分发)与 child→parent(链路回溯),随数据更新
  renderMapRef.current = new Map(layout.layoutNodes.map((x) => [x.key, x]));
  parentsRef.current = new Map();
  for (const e of edges) {
    if (!parentsRef.current.has(e.src)) parentsRef.current.set(e.src, e.dst);
  }

  const gData = useMemo(() => {
    const nodeDatums: G6NodeDatum[] = layout.layoutNodes.map((x) => {
      const pos = positions.get(x.key) ?? { x: 600, y: 380 };
      if (x.fold) {
        return {
          id: x.key,
          kind: x.kind,
          fold: true,
          tested: false,
          inScope: true,
          active: activePath.includes(x.key),
          size: 26,
          lbl: `已折叠 · ${x.hidden.length} 个${COVERAGE_KIND_META[x.kind].label}`,
          iconSrc: FOLD_ICON,
          style: { x: pos.x, y: pos.y },
        };
      }
      const meta = COVERAGE_KIND_META[x.kind];
      const db = x.kind === "service" ? databaseEngine(x.node) : null;
      return {
        id: x.key,
        kind: x.kind,
        fold: false,
        tested: x.node.tested,
        inScope: x.node.inScope,
        active: activePath.includes(x.key),
        size: meta.size,
        lbl: `${x.node.tested ? "✓ " : ""}${trunc(graphLabel(x.node) || meta.label)}`,
        iconSrc: db ? DATABASE_ICON[db] : KIND_ICON[x.kind],
        onlineStatus: x.node.onlineStatus,
        activityLevel: x.node.activityLevel,
        style: { x: pos.x, y: pos.y },
      };
    });
    // server 边是 child→parent 包含;渲染反转成 父→子,箭头沿 入口→资产 阅读方向
    const edgeDatums: G6EdgeDatum[] = layout.layoutEdges.map((e) => ({
      source: e.dst,
      target: e.src,
      active: activePath.includes(e.src) && activePath.includes(e.dst),
      ...(e.rel ? { rel: e.rel } : {}),
    }));
    return { nodes: nodeDatums, edges: edgeDatums };
  }, [layout, positions, activePath]);
  gDataRef.current = gData;

  const isCurrentGraph = useCallback((graph: G6Graph | null): graph is G6Graph => {
    return !!graph && graphRef.current === graph && graph.rendered && !graph.destroyed;
  }, []);

  const syncViewport = useCallback(
    (graph: G6Graph | null = graphRef.current) => {
      // G6 在构建视口阶段也会发 aftertransform,此时视口未就绪:仅首次 render 后读取
      if (!isCurrentGraph(graph)) return;
      const position = graph.getPosition();
      setViewport({ zoom: graph.getZoom(), position: [position[0], position[1]] });
    },
    [isCurrentGraph],
  );

  const resetView = useCallback(async () => {
    setActivePath([]);
    const graph = graphRef.current;
    if (!isCurrentGraph(graph)) return;
    try {
      await graph.zoomTo(1);
      if (!isCurrentGraph(graph)) return;
      // 分区用固定世界坐标,复位到原点而非 fitCenter(空区居中会把列挤偏)
      await graph.translateTo([0, 0]);
      syncViewport(graph);
    } catch (err) {
      if (isCurrentGraph(graph)) console.error("[coverage] reset:", err);
    }
  }, [isCurrentGraph, syncViewport]);

  const applyData = useCallback(() => {
    const graph = graphRef.current;
    if (!graph || graph.destroyed) return;
    graph.setData(gDataRef.current);
    // render() 异步跑布局;若布局落地前组件卸载,g6 会在清空的 context 上抛错——纯 teardown 竞态,吞掉
    void graph
      .render()
      .then(() => {
        if (!isCurrentGraph(graph)) return;
        const active = gDataRef.current.nodes.filter((x) => x.active).map((x) => x.id);
        const result = active.length > 0 ? graph.focusElement(active) : graph.fitCenter();
        return result.then(() => syncViewport(graph));
      })
      .catch((err) => {
        if (graphRef.current === graph && !graph.destroyed) console.error("[coverage] render:", err);
      });
  }, [isCurrentGraph, syncViewport]);

  // 建图(一次);动态 import 缩小首屏,vite 将 @antv/g6 拆为独立 chunk
  useEffect(() => {
    let destroyed = false;
    let graph: G6Graph | null = null;
    const handleViewport = () => syncViewport(graph);
    void (async () => {
      const { Graph } = await import("@antv/g6");
      if (destroyed || !containerRef.current) return;
      graph = new Graph({
        container: containerRef.current,
        autoResize: true,
        zoomRange: [0.35, 3],
        background: "transparent",
        node: {
          style: {
            size: (d: unknown) => nd(d).size,
            fill: (d: unknown) => nodeFill(nd(d)),
            stroke: (d: unknown) => nodeStroke(nd(d)),
            lineWidth: (d: unknown) => (nd(d).fold || !nd(d).inScope ? 1 : nd(d).tested ? 3 : 1.5),
            lineDash: (d: unknown) => (nd(d).fold || !nd(d).inScope ? [3, 3] : [0]),
            iconSrc: (d: unknown) => nd(d).iconSrc,
            iconWidth: (d: unknown) => Math.max(12, nd(d).size * 0.55),
            iconHeight: (d: unknown) => Math.max(12, nd(d).size * 0.55),
            labelText: (d: unknown) => nd(d).lbl,
            labelFontSize: 10,
            labelPlacement: "bottom",
            labelFill: "#475569",
            labelBackground: true,
            labelBackgroundFill: "rgba(255,255,255,0.75)",
            labelBackgroundRadius: 3,
            labelPadding: [1, 3],
            opacity: (d: unknown) => (gDataRef.current.nodes.some((x) => x.active) && !nd(d).active ? 0.5 : 1),
          },
        },
        edge: {
          style: {
            stroke: (d: unknown) => (ed(d).active ? "#0f766e" : "#cbd5e1"),
            lineWidth: (d: unknown) => (ed(d).active ? 2.5 : 1),
            opacity: (d: unknown) => (gDataRef.current.edges.some((e) => e.active) && !ed(d).active ? 0.18 : 1),
            lineDash: (d: unknown) => (ed(d).rel ? [6, 4] : [0]),
            endArrow: true,
          },
        },
        behaviors: ["drag-element", "drag-canvas", "zoom-canvas"],
      });
      graph.on("aftertransform", handleViewport);
      graph.on("afterresize", handleViewport);
      graph.on("node:click", (evt: unknown) => {
        const current = graph;
        if (!isCurrentGraph(current)) return;
        const id = (evt as { target?: { id?: string } }).target?.id;
        if (!id) return;
        const rn = renderMapRef.current.get(id);
        if (!rn) return;
        if (rn.fold) {
          clicksRef.current.onFoldClick(rn);
          return;
        }
        // 链路回溯:child→parent 逐级向上,作为高亮 active path
        const lineage: string[] = [];
        let cursor: string | undefined = rn.key;
        while (cursor && !lineage.includes(cursor)) {
          lineage.push(cursor);
          cursor = parentsRef.current.get(cursor);
        }
        setActivePath(lineage);
        clicksRef.current.onNodeClick(rn.node, lineage);
        void current
          .focusElement(lineage)
          .then(() => syncViewport(current))
          .catch((err) => {
            if (isCurrentGraph(current)) console.error("[coverage] focus:", err);
          });
      });
      graphRef.current = graph;
      applyData();
    })().catch((err) => {
      if (!destroyed) console.error("[coverage] initialize:", err);
    });
    return () => {
      destroyed = true;
      // 先失效实例再销毁:挂起操作的回调绝不能读到替换后的实例
      if (graphRef.current === graph) graphRef.current = null;
      graph?.off("aftertransform", handleViewport);
      graph?.off("afterresize", handleViewport);
      // 先停布局再销毁:缩短「布局在飞、context 被清空」的竞态窗口
      try {
        graph?.stopLayout();
      } catch {
        /* 图可能尚未建成或已无布局上下文 */
      }
      if (graph && !graph.destroyed) graph.destroy();
    };
  }, [applyData, isCurrentGraph, syncViewport]);

  // 可见集合/激活链路变化 → 重新灌数据 + 布局(sig 作重排触发器)
  const sig = useMemo(
    () =>
      `${gData.nodes
        .map((x) => `${x.id}:${x.fold ? "f" : x.tested ? "t" : "u"}`)
        .sort()
        .join(",")}|${gData.edges.length}|${activePath.join(",")}`,
    [gData, activePath],
  );
  useEffect(() => {
    applyData();
  }, [sig, applyData]);

  const zoneLabel: Record<Zone, { title: string; hint: string; bg: string }> = {
    internet: { title: "互联网区", hint: "公网域名、公共 IP 与外部入口", bg: "bg-sky-50/70 dark:bg-sky-950/20" },
    boundary: { title: "边界区", hint: "对外暴露的服务与应用", bg: "bg-amber-50/70 dark:bg-amber-950/15" },
    internal: { title: "内网区", hint: "私有地址承载的业务与数据库", bg: "bg-emerald-50/65 dark:bg-emerald-950/15" },
  };

  return (
    <div className="relative h-full w-full overflow-hidden bg-slate-100/80 dark:bg-slate-950/30">
      {/* 分区背景:三列世界坐标随视口平移/缩放 */}
      <div className="pointer-events-none absolute inset-0 z-0 overflow-hidden">
        <div
          className="absolute top-0 left-0 grid w-[1350px] grid-cols-3"
          style={{
            height: worldHeight,
            transform: `translate(${viewport.position[0]}px, ${viewport.position[1]}px) scale(${viewport.zoom})`,
            transformOrigin: "0 0",
          }}
        >
          {ZONES.map((zone, index) => (
            <div
              key={zone}
              className={`relative border-r border-slate-200/80 dark:border-slate-800/80 ${zoneLabel[zone].bg} ${
                index === 2 ? "border-r-0" : ""
              }`}
            >
              <div className="absolute top-3 left-4">
                <div className="text-sm font-semibold text-slate-700 dark:text-slate-200">{zoneLabel[zone].title}</div>
                <div className="mt-0.5 text-[11px] text-slate-500 dark:text-slate-400">{zoneLabel[zone].hint}</div>
              </div>
              {zoneCounts[zone] === 0 && (
                <div className="absolute top-1/2 left-1/2 -translate-x-1/2 -translate-y-1/2 rounded-md border border-dashed border-slate-300/70 px-3 py-2 text-center text-xs text-slate-400 dark:border-slate-700/70 dark:text-slate-500">
                  该分区暂无节点
                </div>
              )}
            </div>
          ))}
        </div>
      </div>
      <div ref={containerRef} className="relative z-10 h-full w-full pt-12" />
      {/* 视口复位 */}
      <button
        type="button"
        onClick={() => void resetView()}
        title="复位视图"
        className="absolute top-3 right-3 z-20 rounded-md border border-slate-200 bg-white/95 px-2.5 py-1.5 text-xs text-slate-600 shadow-sm backdrop-blur hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-900/95 dark:text-slate-300 dark:hover:bg-slate-800"
      >
        复位视图
      </button>
    </div>
  );
}
