import { useEffect, useMemo } from "react";
import { ChevronDown, ChevronUp, Loader2 } from "lucide-react";
import Drawer from "@/components/common/Drawer";
import { COVERAGE_KIND_META, groupKeyOf, type CoverageKind, type FoldLayoutNode } from "@/lib/coverageLayout";
import type { CoverageGraphNode } from "@/lib/types";
import { useCoverageStore } from "@/stores/useCoverageStore";

// 覆盖图节点抽屉:资产节点看详情(+ 关联意图/事实/发现 refs、子节点分组折叠),
// 折叠组节点看隐藏成员列表(可展开整组或点选单个成员)。Task 2 的 Drawer 作外壳。

function DetailRow({ label, children }: { label: string; children: React.ReactNode }) {
  if (children === undefined || children === null || children === "") return null;
  return (
    <div className="flex items-start gap-3 py-1 text-sm">
      <span className="w-20 shrink-0 text-slate-500 dark:text-slate-400">{label}</span>
      <span className="min-w-0 flex-1 break-words text-slate-900 dark:text-slate-100">{children}</span>
    </div>
  );
}

function ZoneBadge({ node }: { node: CoverageGraphNode }) {
  const zone = node.zone;
  if (!zone) return null;
  const meta =
    zone === "internet"
      ? { label: "互联网区", cls: "bg-sky-100 text-sky-700 dark:bg-sky-950/60 dark:text-sky-300" }
      : zone === "boundary"
        ? { label: "边界区", cls: "bg-amber-100 text-amber-700 dark:bg-amber-950/60 dark:text-amber-300" }
        : { label: "内网区", cls: "bg-emerald-100 text-emerald-700 dark:bg-emerald-950/60 dark:text-emerald-300" };
  return (
    <span className={`rounded px-1.5 py-0.5 text-xs font-medium ${meta.cls}`} title={node.zoneReason}>
      {meta.label}
    </span>
  );
}

function RefList({ title, items }: { title: string; items: Array<{ id: number; state: string; summary: string }> }) {
  if (items.length === 0) return null;
  return (
    <div>
      <h4 className="mb-1 text-xs font-medium text-slate-500 dark:text-slate-400">
        {title}({items.length})
      </h4>
      <div className="flex flex-col gap-1">
        {items.map((r) => (
          <div
            key={r.id}
            className="flex flex-wrap items-start gap-2 rounded-md bg-slate-50 px-2 py-1.5 text-xs dark:bg-slate-800/50"
          >
            <span className="shrink-0 font-mono text-slate-400 dark:text-slate-500">#{r.id}</span>
            {r.state && <span className="shrink-0 text-slate-400 dark:text-slate-500">{r.state}</span>}
            <span className="min-w-32 flex-1 break-words text-slate-800 dark:text-slate-200">{r.summary || "—"}</span>
          </div>
        ))}
      </div>
    </div>
  );
}

/** 资产节点抽屉:详情字段 + 分区徽标 + 关联 refs + 子节点分组折叠 + 原始 JSON。 */
function AssetDrawerContent({ node, onClose }: { node: CoverageGraphNode; onClose: () => void }) {
  const refs = useCoverageStore((s) => s.refs);
  const refsLoading = useCoverageStore((s) => s.refsLoading);
  const refsAssetId = useCoverageStore((s) => s.refsAssetId);
  const loadAssetRefs = useCoverageStore((s) => s.loadAssetRefs);
  const edges = useCoverageStore((s) => s.edges);
  const graphNodes = useCoverageStore((s) => s.nodes);
  const collapsed = useCoverageStore((s) => s.collapsed);
  const collapseGroup = useCoverageStore((s) => s.collapseGroup);
  const expandGroup = useCoverageStore((s) => s.expandGroup);

  const meta = COVERAGE_KIND_META[node.kind];
  const Icon = meta.icon;
  const assetKey = node.assetId != null ? node.assetId : null;

  useEffect(() => {
    if (assetKey != null) void loadAssetRefs(assetKey);
  }, [assetKey, loadAssetRefs]);

  // 子节点分组:该节点下按 kind 分组的直接孩子(与图内折叠集合联动)
  const childGroups = useMemo(() => {
    const kindOf = new Map(graphNodes.map((x) => [x.key, x.kind]));
    const groups = new Map<CoverageKind, number>();
    for (const e of edges) {
      if (e.dst !== node.key) continue;
      const kind = kindOf.get(e.src);
      if (!kind) continue;
      groups.set(kind, (groups.get(kind) ?? 0) + 1);
    }
    return [...groups.entries()];
  }, [edges, graphNodes, node.key]);

  const refsShown = refsAssetId === assetKey && refs != null ? refs : null;

  return (
    <Drawer
      open
      onClose={onClose}
      title={meta.label}
      width="26rem"
    >
      <div className="flex flex-col gap-4">
        <div className="flex items-center gap-2.5">
          <span className={`flex h-8 w-8 shrink-0 items-center justify-center rounded-lg shadow-sm ${meta.iconBg}`}>
            <Icon className="h-4 w-4 text-white" />
          </span>
          <span className="min-w-0 flex-1 truncate font-mono text-xs text-slate-600 dark:text-slate-300" title={node.label}>
            {node.label}
          </span>
          <ZoneBadge node={node} />
        </div>
        <div>
          <DetailRow label="类型">{meta.label}</DetailRow>
          <DetailRow label="状态">
            {!node.inScope ? (
              <span className="text-slate-400 dark:text-slate-500">范围外(仅作连接节点)</span>
            ) : node.tested ? (
              <span className="text-emerald-600 dark:text-emerald-400">范围内 · 已测试</span>
            ) : (
              <span className="text-slate-500 dark:text-slate-400">范围内 · 未测试</span>
            )}
          </DetailRow>
          {node.zone && (
            <DetailRow label="分区">
              <ZoneBadge node={node} />
              {node.zoneReason && (
                <span className="ml-2 text-xs text-slate-400 dark:text-slate-500">{node.zoneReason}</span>
              )}
            </DetailRow>
          )}
          <DetailRow label="域名">{node.domain}</DetailRow>
          <DetailRow label="根域名">{node.rootDomain}</DetailRow>
          <DetailRow label="IP">{node.ip}</DetailRow>
          <DetailRow label="端口">{node.port != null ? <span className="tabular-nums">{node.port}</span> : undefined}</DetailRow>
          <DetailRow label="URL">
            {node.url ? <span className="break-all font-mono text-xs">{node.url}</span> : undefined}
          </DetailRow>
          <DetailRow label="服务类型">{node.serviceType}</DetailRow>
          <DetailRow label="应用">{node.appName}</DetailRow>
          <DetailRow label="页面标题">{node.pageTitle}</DetailRow>
          <DetailRow label="状态码">
            {node.statusCode != null ? <span className="tabular-nums">{node.statusCode}</span> : undefined}
          </DetailRow>
          <DetailRow label="网段">{node.segmentLabel || undefined}</DetailRow>
          <DetailRow label="分段 ID">
            {node.segmentId != null ? <span className="font-mono text-xs">#{node.segmentId}</span> : undefined}
          </DetailRow>
          <DetailRow label="经跳板">
            {node.viaPivotId != null ? <span className="font-mono text-xs">#{node.viaPivotId}</span> : undefined}
          </DetailRow>
          <DetailRow label="跳板类型">{node.pivotKind}</DetailRow>
          <DetailRow label="跳板状态">{node.pivotStatus}</DetailRow>
          <DetailRow label="访问方式">{node.accessKind}</DetailRow>
          <DetailRow label="权限级别">{node.accessPrivilege}</DetailRow>
          <DetailRow label="资产 ID">
            {node.assetId != null ? <span className="font-mono text-xs">#{node.assetId}</span> : undefined}
          </DetailRow>
          <DetailRow label="公司 ID">
            {node.companyId != null ? <span className="font-mono text-xs">#{node.companyId}</span> : undefined}
          </DetailRow>
        </div>
        {(refsLoading || refsShown) && (
          <section className="flex flex-col gap-3 border-t border-slate-200 pt-3 dark:border-slate-800">
            <h4 className="text-xs font-medium text-slate-500 dark:text-slate-400">关联记录</h4>
            {refsLoading ? (
              <div className="flex items-center gap-2 text-xs text-slate-400 dark:text-slate-500">
                <Loader2 className="h-3.5 w-3.5 animate-spin" /> 加载关联记录…
              </div>
            ) : refsShown ? (
              <>
                <RefList title="关联意图" items={refsShown.intents} />
                <RefList title="关联事实" items={refsShown.facts} />
                <RefList title="关联发现" items={refsShown.findings} />
                {refsShown.intents.length + refsShown.facts.length + refsShown.findings.length === 0 && (
                  <p className="text-xs text-slate-400 dark:text-slate-500">该资产暂无关联的意图/事实/发现。</p>
                )}
              </>
            ) : null}
          </section>
        )}
        {childGroups.length > 0 && (
          <section className="border-t border-slate-200 pt-3 dark:border-slate-800">
            <h4 className="mb-1.5 text-xs font-medium text-slate-500 dark:text-slate-400">子节点分组(在图中折叠/展开)</h4>
            <div className="flex flex-col gap-1">
              {childGroups.map(([kind, count]) => {
                const gk = groupKeyOf(node.key, kind);
                const isCollapsed = collapsed.has(gk);
                const km = COVERAGE_KIND_META[kind];
                const KIcon = km.icon;
                return (
                  <div
                    key={gk}
                    className="flex items-center gap-2 rounded-md bg-slate-50 px-2 py-1.5 text-xs dark:bg-slate-800/50"
                  >
                    <span className={`flex h-4 w-4 shrink-0 items-center justify-center rounded ${km.iconBg}`}>
                      <KIcon className="h-2.5 w-2.5 text-white" />
                    </span>
                    <span className="flex-1 text-slate-700 dark:text-slate-200">
                      {km.label} × {count}
                    </span>
                    <button
                      type="button"
                      onClick={() => (isCollapsed ? expandGroup(gk) : collapseGroup(gk))}
                      className="flex items-center gap-1 rounded border border-slate-200 px-1.5 py-0.5 text-slate-600 hover:bg-slate-100 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800"
                    >
                      {isCollapsed ? <ChevronDown className="h-3 w-3" /> : <ChevronUp className="h-3 w-3" />}
                      {isCollapsed ? "展开" : "折叠"}
                    </button>
                  </div>
                );
              })}
            </div>
          </section>
        )}
        <section className="border-t border-slate-200 pt-3 dark:border-slate-800">
          <h4 className="mb-1.5 text-xs font-medium text-slate-500 dark:text-slate-400">原始 JSON</h4>
          <pre className="max-h-64 overflow-auto rounded-md border border-slate-200 bg-slate-50 p-3 font-mono text-xs leading-relaxed break-all whitespace-pre-wrap dark:border-slate-800 dark:bg-slate-800/50">
            {JSON.stringify(node, null, 2)}
          </pre>
        </section>
      </div>
    </Drawer>
  );
}

/** 折叠组抽屉:隐藏成员列表 + 展开整组 / 点选单个成员。 */
function FoldDrawerContent({
  fold,
  onClose,
  onPickHidden,
}: {
  fold: FoldLayoutNode;
  onClose: () => void;
  onPickHidden: (node: CoverageGraphNode) => void;
}) {
  const expandGroup = useCoverageStore((s) => s.expandGroup);
  const meta = COVERAGE_KIND_META[fold.kind];
  const Icon = meta.icon;
  return (
    <Drawer open onClose={onClose} title={`已折叠的${meta.label}(${fold.hidden.length})`} width="26rem">
      <div className="flex h-full flex-col">
        <div className="flex items-center gap-2 pb-2 text-xs text-slate-500 dark:text-slate-400">
          <span className={`flex h-5 w-5 shrink-0 items-center justify-center rounded ${meta.iconBg}`}>
            <Icon className="h-3 w-3 text-white" />
          </span>
          挂载于 {fold.parentKey} · 点击成员查看详情,或展开整组。
        </div>
        <div className="flex min-h-0 flex-1 flex-col gap-1 overflow-auto">
          {fold.hidden.map((x) => {
            const tested = x.tested && x.inScope;
            return (
              <button
                key={x.key}
                type="button"
                onClick={() => onPickHidden(x)}
                className="flex items-center gap-2 rounded-md px-2 py-1.5 text-left text-sm hover:bg-slate-100 dark:hover:bg-slate-800"
              >
                <span
                  className={`flex h-5 w-5 shrink-0 items-center justify-center rounded ${
                    tested ? meta.iconBg : "bg-slate-400 dark:bg-slate-600"
                  }`}
                >
                  <Icon className="h-3 w-3 text-white" />
                </span>
                <span className="min-w-0 flex-1 truncate font-mono text-xs" title={x.label}>
                  {x.label}
                </span>
                {tested && <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-emerald-500" />}
              </button>
            );
          })}
        </div>
        <div className="border-t border-slate-200 pt-3 dark:border-slate-800">
          <button
            type="button"
            onClick={() => {
              expandGroup(fold.groupKey);
              onClose();
            }}
            className="w-full rounded-md border border-slate-200 px-3 py-2 text-sm text-slate-700 hover:bg-slate-100 dark:border-slate-700 dark:text-slate-200 dark:hover:bg-slate-800"
          >
            展开此组({fold.hidden.length} 个成员)
          </button>
        </div>
      </div>
    </Drawer>
  );
}

export interface NodeDrawerProps {
  node: CoverageGraphNode | null;
  fold: FoldLayoutNode | null;
  onClose: () => void;
  /** 折叠列表中点选成员:先展开所在组再选中该节点 */
  onPickHidden: (node: CoverageGraphNode) => void;
}

export default function NodeDrawer({ node, fold, onClose, onPickHidden }: NodeDrawerProps) {
  if (node != null) return <AssetDrawerContent key={node.key} node={node} onClose={onClose} />;
  if (fold != null) return <FoldDrawerContent key={fold.key} fold={fold} onClose={onClose} onPickHidden={onPickHidden} />;
  return null;
}
