import { useEffect, useMemo, useState } from 'react';
import {
  Building,
  ChevronRight,
  CircleDashed,
  Eye,
  Globe,
  LayoutTemplate,
  Link as LinkIcon,
  Network,
  Search,
  Smartphone,
} from 'lucide-react';
import type { AssetTreeNode } from '@/lib/types';
import { formatDate } from '@/lib/formatters';
import Pagination from '@/components/common/Pagination';
import AssetStatusBadge from './AssetStatusBadge';

// 资产库树:company/root_domain/ip/app → subdomain → service → endpoint。
// 后端返回扁平节点(parent key),这里组装成可折叠树;IP 优先作为 service 的父
// 节点,因此「展开某个 IP → 全部服务 → 全部接口」是同一棵树。
const KIND_ICON: Record<string, typeof Globe> = {
  company: Building,
  root_domain: Globe,
  subdomain: Globe,
  ip: Network,
  app: Smartphone,
  service: LayoutTemplate,
  endpoint: LinkIcon,
};

const KIND_LABEL: Record<string, string> = {
  company: '企业',
  root_domain: '根域名',
  subdomain: '子域名',
  ip: 'IP',
  app: '应用',
  service: '服务',
  endpoint: '接口',
};

/** 每页渲染的树行数;大资产库只挂载这一页 DOM,避免一次性铺开数万行。 */
const TREE_PAGE_SIZE = 200;

interface TreeNode extends AssetTreeNode {
  children: TreeNode[];
  depth: number;
}

/** 扁平节点 → 森林(导出供单测)。 */
export function buildAssetLibraryTree(nodes: AssetTreeNode[]): TreeNode[] {
  const byKey = new Map<string, TreeNode>();
  const roots: TreeNode[] = [];
  for (const n of nodes) {
    byKey.set(n.key, { ...n, children: [], depth: 0 });
  }
  for (const n of nodes) {
    const cur = byKey.get(n.key)!;
    const parent = n.parent ? byKey.get(n.parent) : undefined;
    if (parent && parent !== cur) parent.children.push(cur);
    else roots.push(cur);
  }
  const setDepth = (n: TreeNode, d: number) => {
    n.depth = d;
    for (const c of n.children) setDepth(c, d + 1);
  };
  for (const r of roots) setDepth(r, 0);
  return roots;
}

/** 展开状态下的可见行(扁平平铺,供分页渲染)。 */
export function flattenTreeRows(list: TreeNode[], isOpen: (node: TreeNode) => boolean): TreeNode[] {
  const out: TreeNode[] = [];
  const walk = (nodes: TreeNode[]) => {
    for (const node of nodes) {
      out.push(node);
      if (isOpen(node)) walk(node.children);
    }
  };
  walk(list);
  return out;
}

function filterTree(nodes: TreeNode[], keyword: string): TreeNode[] {
  const kw = keyword.trim().toLowerCase();
  if (!kw) return nodes;
  const out: TreeNode[] = [];
  for (const n of nodes) {
    const children = filterTree(n.children, kw);
    if (n.label.toLowerCase().includes(kw) || children.length > 0) {
      out.push({ ...n, children });
    }
  }
  return out;
}

function collectKeys(nodes: TreeNode[], into = new Set<string>()): Set<string> {
  for (const n of nodes) {
    into.add(n.key);
    collectKeys(n.children, into);
  }
  return into;
}

function StatusPill({ status }: { status?: string }) {
  if (status === 'alive') {
    return <span className="rounded bg-emerald-100 px-1.5 py-0.5 text-[10px] text-emerald-700 dark:bg-emerald-900/50 dark:text-emerald-300">存活</span>;
  }
  if (status === 'offline') {
    return <span className="rounded bg-red-100 px-1.5 py-0.5 text-[10px] text-red-700 dark:bg-red-900/50 dark:text-red-300">离线</span>;
  }
  return null;
}

function TreeRow({
  node,
  open,
  selected,
  onToggle,
  onToggleSelect,
  onOpenDetail,
}: {
  node: TreeNode;
  open: boolean;
  selected: boolean;
  onToggle: () => void;
  onToggleSelect: (id: number) => void;
  onOpenDetail: (id: number) => void;
}) {
  const Icon = KIND_ICON[node.kind] ?? CircleDashed;
  const hasChildren = node.children.length > 0;
  const detail = [
    node.summary,
    (node.services ?? 0) > 0 ? `服务 ${node.services}` : "",
    (node.endpoints ?? 0) > 0 ? `接口 ${node.endpoints}` : "",
  ]
    .filter(Boolean)
    .join(" · ");
  const ops = [
    node.privilegeCount ? `权 ${node.privilegeCount}` : "",
    node.footholdCount ? `据 ${node.footholdCount}` : "",
    node.accessPathCount ? `路 ${node.accessPathCount}` : "",
  ]
    .filter(Boolean)
    .join(" · ");
  const network = node.networkPosition && node.networkPosition !== "unknown" ? node.networkPosition : "";
  const networkText = network === "internal" ? "内网" : network === "external" ? "外网" : network;
  const networkLabel = [networkText, node.pivotKind ? "跳板" : ""].filter(Boolean).join(" · ");
  return (
    <tr className="border-t border-slate-100 align-middle hover:bg-slate-50 dark:border-slate-800 dark:hover:bg-slate-800/50">
      <td className="px-2 py-1.5">
        <div className="flex min-w-0 items-center gap-1" style={{ paddingLeft: `${node.depth * 14}px` }}>
          {node.assetId ? (
            <input
              type="checkbox"
              checked={selected}
              onChange={() => onToggleSelect(node.assetId!)}
              aria-label={`选择资产 ${node.label}`}
              className="shrink-0"
            />
          ) : (
            <span className="w-3.5 shrink-0" />
          )}
          {hasChildren ? (
            <button
              type="button"
              aria-label={open ? `折叠 ${node.label}` : `展开 ${node.label}`}
              onClick={onToggle}
              className="shrink-0 rounded p-0.5 text-slate-400 hover:text-slate-600 dark:hover:text-slate-300"
            >
              <ChevronRight className={`h-3.5 w-3.5 transition-transform ${open ? 'rotate-90' : ''}`} />
            </button>
          ) : (
            <span className="w-4 shrink-0" />
          )}
          <Icon className="h-3.5 w-3.5 shrink-0 text-slate-400" aria-hidden="true" />
          <button
            type="button"
            onClick={() => {
              // 有子节点的行优先展开/折叠,避免打开详情抽屉后遮住顶部页签;
              // 详情走右侧眼睛按钮,叶子资产仍可直接点开。
              if (hasChildren) onToggle();
              else if (node.assetId) onOpenDetail(node.assetId);
            }}
            className="min-w-0 flex-1 truncate py-0.5 text-left text-[13px] hover:text-emerald-600 dark:hover:text-emerald-400"
            title={`${KIND_LABEL[node.kind] ?? node.kind} · ${node.label}`}
          >
            {node.label}
          </button>
        </div>
      </td>
      <td className="px-2 py-1.5">
        <span className="block truncate text-[11px] text-slate-500 dark:text-slate-400" title={detail || undefined}>
          {detail || "—"}
        </span>
      </td>
      <td className="px-2 py-1.5">
        {node.onlineStatus ? (
          <AssetStatusBadge status={node.onlineStatus} />
        ) : node.assetStatus ? (
          <StatusPill status={node.assetStatus} />
        ) : (
          <span className="text-[11px] text-slate-400">—</span>
        )}
      </td>
      <td className="px-2 py-1.5">
        {node.categoryName ? (
          <span className="inline-block max-w-full truncate rounded bg-sky-100 px-1.5 py-0.5 text-[10px] text-sky-700 dark:bg-sky-900/50 dark:text-sky-300">
            {node.categoryName}
          </span>
        ) : (
          <span className="text-[11px] text-slate-400">—</span>
        )}
      </td>
      <td className="px-2 py-1.5">
        <span
          className="block truncate text-[11px] text-slate-500 dark:text-slate-400"
          title={[networkText, node.segmentLabel, node.pivotKind].filter(Boolean).join(" · ")}
        >
          {networkLabel || "—"}
        </span>
      </td>
      <td className="px-2 py-1.5">
        <span className="block truncate text-[10px] tabular-nums text-slate-500 dark:text-slate-400">{ops || "—"}</span>
      </td>
      <td className="px-2 py-1.5">
        <span className="block truncate text-[10px] text-slate-400" title={node.lastSeen}>
          {node.lastSeen ? formatDate(node.lastSeen) : "—"}
        </span>
      </td>
      <td className="px-2 py-1 text-right">
        {node.assetId ? (
          <button
            type="button"
            onClick={() => onOpenDetail(node.assetId!)}
            className="rounded p-0.5 text-slate-400 hover:bg-slate-200 hover:text-slate-600 dark:hover:bg-slate-700 dark:hover:text-slate-200"
            title="查看详情"
            aria-label={`查看 ${node.label} 详情`}
          >
            <Eye className="h-3.5 w-3.5" />
          </button>
        ) : null}
      </td>
    </tr>
  );
}

export default function AssetLibraryTree({
  nodes,
  loading,
  error,
  matched,
  total,
  selectedIds,
  onToggleSelect,
  onToggleSelectAll,
  onOpenDetail,
}: {
  nodes: AssetTreeNode[];
  loading: boolean;
  error: string | null;
  matched: number;
  total: number;
  selectedIds: number[];
  onToggleSelect: (id: number) => void;
  onToggleSelectAll: (ids: number[]) => void;
  onOpenDetail: (id: number) => void;
}) {
  const [keyword, setKeyword] = useState('');
  const [expanded, setExpanded] = useState<Set<string>>(() => new Set());

  const roots = useMemo(() => buildAssetLibraryTree(nodes), [nodes]);
  const visible = useMemo(() => filterTree(roots, keyword), [roots, keyword]);
  const searching = keyword.trim() !== '';
  const searchKeys = useMemo(() => (searching ? collectKeys(visible) : null), [searching, visible]);

  const toggle = (key: string) => {
    setExpanded((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  };
  const expandAll = () => setExpanded(collectKeys(visible));
  const collapseAll = () => setExpanded(new Set());

  const flatRows = useMemo(
    () => flattenTreeRows(visible, (node) => (searchKeys ? searchKeys.has(node.key) : expanded.has(node.key))),
    [visible, searchKeys, expanded],
  );
  const totalPages = Math.max(1, Math.ceil(flatRows.length / TREE_PAGE_SIZE));
  const [page, setPage] = useState(1);
  const currentPage = Math.min(page, totalPages);

  useEffect(() => {
    setPage(1);
  }, [keyword, nodes]);
  useEffect(() => {
    if (page > totalPages) setPage(totalPages);
  }, [page, totalPages]);

  const pageRows = useMemo(
    () => flatRows.slice((currentPage - 1) * TREE_PAGE_SIZE, currentPage * TREE_PAGE_SIZE),
    [flatRows, currentPage],
  );
  const allAssetIds = useMemo(
    () => pageRows.flatMap((node) => (node.assetId ? [node.assetId] : [])),
    [pageRows],
  );
  const allSelected = allAssetIds.length > 0 && allAssetIds.every((id) => selectedIds.includes(id));

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-2">
      <div className="flex flex-wrap items-center gap-2">
        <label className="flex items-center gap-1.5 text-xs text-slate-500 dark:text-slate-400">
          <input
            type="checkbox"
            checked={allSelected}
            onChange={() => onToggleSelectAll(allAssetIds)}
            aria-label="全选本页资产"
          />
          全选本页
        </label>
        <label className="relative w-64">
          <Search className="pointer-events-none absolute left-2 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-400" />
          <input
            className="input pl-7"
            placeholder="树内搜索标签…"
            value={keyword}
            onChange={(e) => setKeyword(e.target.value)}
          />
        </label>
        <span className="text-xs text-slate-400 dark:text-slate-500">
          匹配 {matched} / 资产库 {total}
        </span>
        <div className="ml-auto flex items-center gap-1.5">
          <button
            type="button"
            onClick={expandAll}
            className="rounded-md border border-slate-300 px-2 py-1 text-xs text-slate-500 hover:bg-slate-100 dark:border-slate-700 dark:text-slate-400 dark:hover:bg-slate-800"
          >
            展开全部
          </button>
          <button
            type="button"
            onClick={collapseAll}
            className="rounded-md border border-slate-300 px-2 py-1 text-xs text-slate-500 hover:bg-slate-100 dark:border-slate-700 dark:text-slate-400 dark:hover:bg-slate-800"
          >
            折叠全部
          </button>
        </div>
      </div>
      {error && (
        <p role="alert" className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-600 dark:border-red-900 dark:bg-red-950 dark:text-red-400">
          {error}
        </p>
      )}
      <div className="min-h-0 flex-1 overflow-auto rounded-xl border border-slate-200 dark:border-slate-800">
        <table className="w-full min-w-[980px] table-fixed border-collapse text-sm">
          <colgroup>
            <col className="w-[25%]" />
            <col className="w-[27%]" />
            <col className="w-[8%]" />
            <col className="w-[9%]" />
            <col className="w-[7%]" />
            <col className="w-[9%]" />
            <col className="w-[9%]" />
            <col className="w-[6%]" />
          </colgroup>
          <thead className="sticky top-0 z-10 bg-slate-50 text-left text-[11px] text-slate-500 dark:bg-slate-900 dark:text-slate-400">
            <tr>
              <th className="px-2 py-1.5 font-medium">资产</th>
              <th className="px-2 py-1.5 font-medium">详情</th>
              <th className="px-2 py-1.5 font-medium">状态</th>
              <th className="px-2 py-1.5 font-medium">分类</th>
              <th className="px-2 py-1.5 font-medium">网络</th>
              <th className="px-2 py-1.5 font-medium">攻防</th>
              <th className="px-2 py-1.5 font-medium">最近活跃</th>
              <th className="px-2 py-1.5 font-medium" />
            </tr>
          </thead>
          <tbody>
            {loading ? (
              <tr>
                <td colSpan={8} className="p-3 text-xs text-slate-400 dark:text-slate-500">
                  加载资产树…
                </td>
              </tr>
            ) : flatRows.length === 0 ? (
              <tr>
                <td colSpan={8} className="p-3 text-xs text-slate-400 dark:text-slate-500">
                  {keyword.trim() ? '树内没有匹配的标签。' : '当前筛选下没有资产。'}
                </td>
              </tr>
            ) : (
              pageRows.map((node) => (
                <TreeRow
                  key={node.key}
                  node={node}
                  open={searchKeys ? true : expanded.has(node.key)}
                  selected={node.assetId ? selectedIds.includes(node.assetId) : false}
                  onToggle={() => toggle(node.key)}
                  onToggleSelect={onToggleSelect}
                  onOpenDetail={onOpenDetail}
                />
              ))
            )}
          </tbody>
        </table>
      </div>
      {flatRows.length > TREE_PAGE_SIZE && !loading ? (
        <Pagination page={currentPage} totalPages={totalPages} onPage={setPage} total={flatRows.length} />
      ) : null}
    </div>
  );
}
