import { useEffect, useMemo, useState } from 'react';
import {
  Bug,
  Building,
  ChevronRight,
  CircleDashed,
  Eye,
  Globe,
  LayoutTemplate,
  Link as LinkIcon,
  Network,
  Search,
  Shield,
  Smartphone,
} from 'lucide-react';
import type { AssetTreeNode } from '@/lib/types';
import { formatDate } from '@/lib/formatters';
import {
  buildAssetLibraryTree,
  filterAssetLibraryTree,
  flattenTreeRows,
  isTreeHit,
  selectAllFilteredAssetIds,
  type TreeNode,
} from '@/lib/assetTree';
import Pagination from '@/components/common/Pagination';
import AssetStatusBadge from './AssetStatusBadge';

export { buildAssetLibraryTree, flattenTreeRows } from '@/lib/assetTree';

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
  segment: Shield,
};

const KIND_LABEL: Record<string, string> = {
  company: '企业',
  root_domain: '根域名',
  subdomain: '子域名',
  ip: 'IP',
  app: '应用',
  service: '服务',
  endpoint: '接口',
  segment: '内网',
};

/** 每页渲染的树行数;大资产库只挂载这一页 DOM,避免一次性铺开数万行。 */
const TREE_PAGE_SIZE = 200;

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

/** 资产漏洞徽标:颜色取最高严重度,数字为子树内去重后的漏洞数。 */
function FindingPill({ node }: { node: TreeNode }) {
  if (!node.findings) return null;
  const tone = node.critical
    ? "bg-red-100 text-red-700 dark:bg-red-900/50 dark:text-red-300"
    : node.high
      ? "bg-orange-100 text-orange-700 dark:bg-orange-900/50 dark:text-orange-300"
      : node.medium
        ? "bg-amber-100 text-amber-700 dark:bg-amber-900/50 dark:text-amber-300"
        : "bg-sky-100 text-sky-700 dark:bg-sky-900/50 dark:text-sky-300";
  const detail = `漏洞 ${node.findings}：严重 ${node.critical ?? 0} · 高危 ${node.high ?? 0} · 中危 ${node.medium ?? 0} · 低危 ${node.low ?? 0}`;
  return (
    <span
      title={detail}
      aria-label={detail}
      className={`inline-flex shrink-0 items-center gap-0.5 rounded px-1.5 py-0.5 text-[10px] font-medium ${tone}`}
    >
      <Bug className="h-2.5 w-2.5" />
      {node.findings}
    </span>
  );
}

function TreeRow({
  node,
  open,
  selected,
  hit,
  onToggle,
  onToggleSelect,
  onOpenDetail,
}: {
  node: TreeNode;
  open: boolean;
  selected: boolean;
  /** 是否命中当前筛选;false 表示仅为展示层级而带出的上下文行 */
  hit: boolean;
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
  // 已获权限优先展示账号/级别/利用方式;有摘要时不再重复「权 N」计数。
  const privilegeLabel = node.privilegeSummary ? `权限 ${node.privilegeSummary}` : "";
  const ops = [
    !node.privilegeSummary && node.privilegeCount ? `权 ${node.privilegeCount}` : "",
    node.footholdCount ? `据 ${node.footholdCount}` : "",
    node.accessPathCount ? `路 ${node.accessPathCount}` : "",
  ]
    .filter(Boolean)
    .join(" · ");
  // 权限摘要与攻防计数同一行,避免行高/列内容错位变形。
  const opsText = [privilegeLabel, ops].filter(Boolean).join(" · ");
  const network = node.networkPosition && node.networkPosition !== "unknown" ? node.networkPosition : "";
  const networkText = network === "internal" ? "内网" : network === "external" ? "外网" : network;
  const networkLabel = [networkText, node.pivotKind ? "跳板" : ""].filter(Boolean).join(" · ");
  // 只有"为展示层级带出的资产祖先"才淡化;企业/内网下拉等结构节点保持正常显示。
  const dimmed = !hit && !!node.assetId;
  // 有漏洞的目标行加一层淡色底,配合漏洞列快速定位。
  const vulnTone = node.critical
    ? "bg-red-50/60 dark:bg-red-950/15"
    : node.high
      ? "bg-orange-50/50 dark:bg-orange-950/10"
      : "";
  return (
    <tr className={`border-t border-slate-100 align-middle hover:bg-slate-50 dark:border-slate-800 dark:hover:bg-slate-800/50 ${vulnTone} ${dimmed ? "opacity-60" : ""}`}>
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
          {!hit && node.assetId ? (
            <span
              className="shrink-0 rounded bg-slate-100 px-1 py-0.5 text-[9px] text-slate-400 dark:bg-slate-800 dark:text-slate-500"
              title="上下文行:仅用于展示层级,不计入当前筛选结果,也不会被全选选中"
            >
              上下文
            </span>
          ) : null}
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
        {node.findings ? (
          <FindingPill node={node} />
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
        <span
          className={`block truncate text-[10px] tabular-nums ${
            node.privilegeSummary
              ? "font-medium text-amber-700 dark:text-amber-300"
              : "text-slate-500 dark:text-slate-400"
          }`}
          title={opsText || undefined}
        >
          {opsText || "—"}
        </span>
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
  keyword: controlledKeyword,
  onKeywordChange,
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
  /** 受控搜索词:页面需要据此把探活范围收窄到树内命中行 */
  keyword?: string;
  onKeywordChange?: (value: string) => void;
}) {
  const [localKeyword, setLocalKeyword] = useState('');
  const keyword = controlledKeyword ?? localKeyword;
  const setKeyword = onKeywordChange ?? setLocalKeyword;
  const [expanded, setExpanded] = useState<Set<string>>(() => new Set());
  const [onlyVuln, setOnlyVuln] = useState(false);

  const roots = useMemo(() => buildAssetLibraryTree(nodes), [nodes]);
  const visible = useMemo(() => filterAssetLibraryTree(roots, keyword, onlyVuln), [roots, keyword, onlyVuln]);
  const searching = keyword.trim() !== '' || onlyVuln;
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
  }, [keyword, nodes, onlyVuln]);
  useEffect(() => {
    if (page > totalPages) setPage(totalPages);
  }, [page, totalPages]);

  const pageRows = useMemo(
    () => flatRows.slice((currentPage - 1) * TREE_PAGE_SIZE, currentPage * TREE_PAGE_SIZE),
    [flatRows, currentPage],
  );
  // 本页只选命中筛选的行;作为上下文展示的在线父行不能被批量选中。
  const pageHitIds = useMemo(
    () => pageRows.filter((node) => isTreeHit(node, keyword)).flatMap((node) => (node.assetId ? [node.assetId] : [])),
    [pageRows, keyword],
  );
  const allSelected = pageHitIds.length > 0 && pageHitIds.every((id) => selectedIds.includes(id));
  // 跨分页的全量筛选结果:服务端标记的命中项;树内搜索时取标签直接命中的行。
  const filteredAssetIds = useMemo(
    () => selectAllFilteredAssetIds(nodes, keyword),
    [nodes, keyword],
  );
  const allFilteredSelected =
    filteredAssetIds.length > 0 && filteredAssetIds.every((id) => selectedIds.includes(id));

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-2">
      <div className="flex flex-wrap items-center gap-2">
        <label className="flex items-center gap-1.5 text-xs text-slate-500 dark:text-slate-400">
          <input
            type="checkbox"
            checked={allSelected}
            onChange={() => onToggleSelectAll(pageHitIds)}
            aria-label="全选本页资产"
            title="只选中本页命中筛选的资产,不含上下文父行"
          />
          全选本页命中
        </label>
        <button
          type="button"
          onClick={() => onToggleSelectAll(filteredAssetIds)}
          disabled={filteredAssetIds.length === 0}
          className="rounded-md border border-slate-300 px-2 py-1 text-xs text-slate-500 hover:bg-slate-100 disabled:opacity-40 dark:border-slate-700 dark:text-slate-400 dark:hover:bg-slate-800"
          title="跨分页选中当前筛选命中的全部资产(不含仅作上下文显示的父行)"
        >
          {allFilteredSelected ? "取消全选筛选结果" : `全选筛选结果 (${filteredAssetIds.length})`}
        </button>
        <label className="flex items-center gap-1.5 text-xs text-slate-500 dark:text-slate-400">
          <input
            type="checkbox"
            checked={onlyVuln}
            onChange={(e) => setOnlyVuln(e.target.checked)}
            aria-label="只看有漏洞的资产"
            title="只显示自身或子树中存在有效漏洞的资产"
          />
          <Bug className="h-3 w-3 text-red-500" />
          仅有漏洞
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
            <col className="w-[22%]" />
            <col className="w-[20%]" />
            <col className="w-[8%]" />
            <col className="w-[8%]" />
            <col className="w-[9%]" />
            <col className="w-[7%]" />
            <col className="w-[13%]" />
            <col className="w-[8%]" />
            <col className="w-[5%]" />
          </colgroup>
          <thead className="sticky top-0 z-10 bg-slate-50 text-left text-[11px] text-slate-500 dark:bg-slate-900 dark:text-slate-400">
            <tr>
              <th className="px-2 py-1.5 font-medium">资产</th>
              <th className="px-2 py-1.5 font-medium">详情</th>
              <th className="px-2 py-1.5 font-medium">状态</th>
              <th className="px-2 py-1.5 font-medium">漏洞</th>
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
                <td colSpan={9} className="p-3 text-xs text-slate-400 dark:text-slate-500">
                  加载资产树…
                </td>
              </tr>
            ) : flatRows.length === 0 ? (
              <tr>
                <td colSpan={9} className="p-3 text-xs text-slate-400 dark:text-slate-500">
                  {onlyVuln
                    ? '当前筛选下没有带漏洞的资产。'
                    : keyword.trim()
                      ? '树内没有匹配的标签。'
                      : '当前筛选下没有资产。'}
                </td>
              </tr>
            ) : (
              pageRows.map((node) => (
                <TreeRow
                  key={node.key}
                  node={node}
                  open={searchKeys ? true : expanded.has(node.key)}
                  selected={node.assetId ? selectedIds.includes(node.assetId) : false}
                  hit={onlyVuln ? (node.findings ?? 0) > 0 : isTreeHit(node, keyword)}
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
