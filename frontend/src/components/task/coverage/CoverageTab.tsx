import { useCallback, useEffect, useMemo, useState } from "react";
import { ChevronDown, ChevronUp, Loader2, RotateCcw, Waypoints } from "lucide-react";
import type { TaskTabProps } from "@/components/task/tabRegistry";
import EmptyState from "@/components/common/EmptyState";
import CoverageGraph from "@/components/task/coverage/CoverageGraph";
import NodeDrawer from "@/components/task/coverage/NodeDrawer";
import TopologyMappingPanel from "@/components/task/coverage/TopologyMappingPanel";
import { COVERAGE_KIND_META, groupKeyOf, type FoldLayoutNode } from "@/lib/coverageLayout";
import type { CoverageGraphNode } from "@/lib/types";
import { useCoverageStore } from "@/stores/useCoverageStore";

// 资产覆盖图 tab(上游对照 up:…/coverage-graph-tab.tsx 语义):
// G6 分区三列覆盖图 + kind 分组折叠 + 节点抽屉 + 拓扑映射;数据面在 useCoverageStore,
// 与 assets tab 同源(任务资产库)不同视角——这里是拓扑关系视角。

export default function CoverageTab({ taskId }: TaskTabProps) {
  const load = useCoverageStore((s) => s.load);
  const refresh = useCoverageStore((s) => s.refresh);
  const nodes = useCoverageStore((s) => s.nodes);
  const loading = useCoverageStore((s) => s.loading);
  const error = useCoverageStore((s) => s.error);
  const expandAll = useCoverageStore((s) => s.expandAll);
  const expandGroup = useCoverageStore((s) => s.expandGroup);
  const [panelOpen, setPanelOpen] = useState(true);
  const [selectedNode, setSelectedNode] = useState<CoverageGraphNode | null>(null);
  const [selectedFold, setSelectedFold] = useState<FoldLayoutNode | null>(null);

  useEffect(() => {
    void load(taskId);
    return () => useCoverageStore.getState().reset();
  }, [taskId, load]);

  const stats = useMemo(
    () => ({
      total: nodes.length,
      inScope: nodes.filter((x) => x.inScope).length,
      tested: nodes.filter((x) => x.inScope && x.tested).length,
    }),
    [nodes],
  );

  const onNodeClick = useCallback((node: CoverageGraphNode) => {
    setSelectedFold(null);
    setSelectedNode(node);
  }, []);

  const onFoldClick = useCallback((fold: FoldLayoutNode) => {
    setSelectedNode(null);
    setSelectedFold(fold);
  }, []);

  // 折叠列表点选成员:展开所在组、关闭折叠抽屉、选中该成员
  const onPickHidden = useCallback(
    (node: CoverageGraphNode) => {
      if (selectedFold) expandGroup(groupKeyOf(selectedFold.parentKey, node.kind));
      setSelectedFold(null);
      setSelectedNode(node);
    },
    [selectedFold, expandGroup],
  );

  const closeDrawer = useCallback(() => {
    setSelectedNode(null);
    setSelectedFold(null);
  }, []);

  if (loading && nodes.length === 0) {
    return (
      <div className="flex h-96 items-center justify-center text-slate-400 dark:text-slate-500">
        <Loader2 className="h-5 w-5 animate-spin" />
      </div>
    );
  }

  if (error && nodes.length === 0) {
    return <EmptyState title="覆盖图加载失败" hint={error} />;
  }

  if (nodes.length === 0) {
    return (
      <EmptyState
        icon={Waypoints}
        title="暂无资产覆盖数据"
        hint="任务关联范围内资产后,公司/域名/IP/服务/应用/接口会在这里按分区出图。"
        action={
          <button
            type="button"
            onClick={() => void refresh()}
            className="rounded-md border border-slate-200 px-3 py-1.5 text-sm text-slate-600 hover:bg-slate-100 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800"
          >
            重新加载
          </button>
        }
      />
    );
  }

  return (
    <div className="space-y-2">
      <div className="h-[68vh] overflow-hidden rounded-xl border border-slate-200 dark:border-slate-800">
        <div className="relative h-full w-full">
          <CoverageGraph onNodeClick={onNodeClick} onFoldClick={onFoldClick} />
          {/* 拓扑映射面板(左上) */}
          <div className="pointer-events-none absolute top-3 left-3 z-20 w-[min(300px,calc(100%-1.5rem))]">
            <TopologyMappingPanel />
          </div>
          {/* 图例 + 统计 + 展开/折叠控制(左下,可收起) */}
          <div
            className={`pointer-events-auto absolute bottom-3 left-3 z-20 rounded-lg border border-slate-200 bg-white/95 shadow-sm backdrop-blur dark:border-slate-800 dark:bg-slate-900/95 ${
              panelOpen ? "flex max-h-[calc(100%-6rem)] w-[min(360px,calc(100%-1.5rem))] flex-col gap-2 overflow-auto p-3 text-xs" : "flex items-center gap-2 px-2.5 py-2 text-xs"
            }`}
          >
            <div className="flex items-center justify-between gap-2">
              <div className="flex min-w-0 flex-1 items-center gap-2">
                <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-md bg-emerald-100 text-emerald-700 dark:bg-emerald-950/60 dark:text-emerald-300">
                  <Waypoints className="h-3.5 w-3.5" />
                </span>
                <span className="truncate text-slate-500 dark:text-slate-400">
                  资产 {stats.total} · 范围内 <span className="font-semibold tabular-nums text-slate-800 dark:text-slate-100">{stats.inScope}</span> · 已测试{" "}
                  <span className="font-semibold tabular-nums text-emerald-600 dark:text-emerald-400">{stats.tested}</span>
                </span>
              </div>
              <div className="flex shrink-0 items-center gap-1">
                <button
                  type="button"
                  onClick={expandAll}
                  title="展开全部分组"
                  className="rounded border border-slate-200 px-1.5 py-0.5 text-slate-600 hover:bg-slate-100 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800"
                >
                  全展开
                </button>
                <button
                  type="button"
                  onClick={() => void refresh()}
                  title="重新加载覆盖图"
                  className="rounded border border-slate-200 px-1.5 py-0.5 text-slate-600 hover:bg-slate-100 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800"
                >
                  <RotateCcw className="h-3 w-3" />
                </button>
                <button
                  type="button"
                  onClick={() => setPanelOpen((v) => !v)}
                  title={panelOpen ? "收起图例" : "展开图例"}
                  className="rounded border border-slate-200 px-1.5 py-0.5 text-slate-600 hover:bg-slate-100 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800"
                >
                  {panelOpen ? <ChevronDown className="h-3 w-3" /> : <ChevronUp className="h-3 w-3" />}
                </button>
              </div>
            </div>
            {panelOpen && (
              <>
                <div className="flex flex-wrap gap-x-3 gap-y-1.5 border-t border-slate-200 pt-2 dark:border-slate-800">
                  {Object.entries(COVERAGE_KIND_META).map(([kind, meta]) => {
                    const Icon = meta.icon;
                    return (
                      <span key={kind} className="inline-flex items-center gap-1.5 text-slate-700 dark:text-slate-200">
                        <span className={`flex h-4 w-4 items-center justify-center rounded ${meta.iconBg}`}>
                          <Icon className="h-2.5 w-2.5 text-white" />
                        </span>
                        {meta.label}
                      </span>
                    );
                  })}
                </div>
                <div className="flex flex-wrap gap-x-3 gap-y-1.5 border-t border-slate-200 pt-2 text-slate-500 dark:border-slate-800 dark:text-slate-400">
                  <span className="inline-flex items-center gap-1.5">
                    <span className="h-3 w-3 rounded-full bg-emerald-600" /> 已测试
                  </span>
                  <span className="inline-flex items-center gap-1.5">
                    <span className="h-3 w-3 rounded-full bg-slate-400" /> 范围内未测试
                  </span>
                  <span className="inline-flex items-center gap-1.5">
                    <span className="h-3 w-3 rounded-full border border-dashed border-slate-400 bg-slate-200 dark:bg-slate-700" /> 范围外(连接节点)
                  </span>
                </div>
                <div className="flex flex-wrap gap-x-3 gap-y-1.5 border-t border-slate-200 pt-2 text-slate-500 dark:border-slate-800 dark:text-slate-400">
                  <span className="inline-flex items-center gap-1.5">
                    <span className="h-2.5 w-2.5 rounded-full bg-sky-400" /> 互联网区
                  </span>
                  <span className="inline-flex items-center gap-1.5">
                    <span className="h-2.5 w-2.5 rounded-full bg-amber-400" /> 边界区
                  </span>
                  <span className="inline-flex items-center gap-1.5">
                    <span className="h-2.5 w-2.5 rounded-full bg-emerald-400" /> 内网区
                  </span>
                </div>
                <p className="border-t border-slate-200 pt-2 leading-relaxed text-slate-400 dark:border-slate-800 dark:text-slate-500">
                  点击节点查看详情与关联记录;点击「已折叠」圆片展开分组;拖拽/滚轮可平移缩放。
                </p>
              </>
            )}
          </div>
          <NodeDrawer node={selectedNode} fold={selectedFold} onClose={closeDrawer} onPickHidden={onPickHidden} />
        </div>
      </div>
    </div>
  );
}
