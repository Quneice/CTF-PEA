import { useMemo, useState, type ReactNode } from 'react';
import {
  Building,
  ChevronRight,
  CircleDashed,
  Globe,
  Link as LinkIcon,
  Network,
  RefreshCw,
  Search,
  Smartphone,
  LayoutTemplate,
} from 'lucide-react';
import type { FindingAssetNodeRow } from '@/stores/useFindingsStore';

// 资产树(findings「按资产」视图左树):只含带发现的资产及其祖先,计数为子树聚合。
// 语义移植 up:_components/asset-tree.tsx(6997a46);刷新机制按上游实际实现:
// 树不随选中节点变化、不轮询、无 SSE —— 进入视图/筛选变化时查一次,行内改动后由页面主动重拉。

const KIND_ICON: Record<string, typeof Globe> = {
  company: Building,
  root_domain: Globe,
  subdomain: Globe,
  ip: Network,
  app: Smartphone,
  service: LayoutTemplate,
  endpoint: LinkIcon,
  none: CircleDashed,
};

const KIND_LABEL: Record<string, string> = {
  company: '企业',
  root_domain: '根域名',
  subdomain: '子域名',
  ip: 'IP',
  app: '应用',
  service: '服务',
  endpoint: '接口',
  none: '未关联',
};

interface TreeNode extends FindingAssetNodeRow {
  children: TreeNode[];
  depth: number;
  /** 树上真正渲染的文字;完整 label 保留(悬停提示用)。 */
  display: string;
}

function stripBrackets(host: string) {
  return host.startsWith('[') && host.endsWith(']') ? host.slice(1, -1) : host;
}

function parseAssetURL(raw: string): URL | null {
  try {
    return new URL(raw);
  } catch {
    return null;
  }
}

function hostOf(label: string): string {
  const url = parseAssetURL(label);
  if (url) return stripBrackets(url.hostname);
  const hostPort = label.match(/^(.+):(\d+)$/);
  return stripBrackets(hostPort ? hostPort[1] : label);
}

/** 深层节点去掉与父节点重复的前缀(host/根域名),保住端口/路径等有信息量的部分。 */
function shortLabel(node: FindingAssetNodeRow, parent?: FindingAssetNodeRow): string {
  if (!parent) return node.label;
  if (node.kind === 'subdomain' && node.label.endsWith(`.${parent.label}`)) {
    return node.label.slice(0, -(parent.label.length + 1)) || node.label;
  }
  if (node.kind !== 'service' && node.kind !== 'endpoint') return node.label;
  if (node.label.startsWith(parent.label)) {
    return node.label.slice(parent.label.length) || node.label;
  }
  if (hostOf(node.label) !== hostOf(parent.label)) return node.label;
  const url = parseAssetURL(node.label);
  if (!url) return node.label;
  if (node.kind === 'endpoint') return `${url.pathname}${url.search}` || '/';
  const scheme = url.protocol.replace(':', '');
  const port = url.port || (url.protocol === 'https:' ? '443' : '80');
  return `${scheme} :${port}`;
}

/** 节点数组组装成树;父节点缺失(截断丢层)时上提为顶层,不让子树消失。 */
export function buildAssetTree(nodes: FindingAssetNodeRow[]): TreeNode[] {
  const byKey = new Map<string, TreeNode>();
  for (const node of nodes) byKey.set(node.key, { ...node, children: [], depth: 0, display: node.label });
  const roots: TreeNode[] = [];
  for (const node of nodes) {
    const current = byKey.get(node.key);
    if (!current) continue;
    const parent = node.parent ? byKey.get(node.parent) : undefined;
    if (parent) {
      parent.children.push(current);
      current.display = shortLabel(node, parent);
    } else {
      roots.push(current);
    }
  }
  const setDepth = (node: TreeNode, depth: number) => {
    node.depth = depth;
    for (const child of node.children) setDepth(child, depth + 1);
  };
  for (const root of roots) setDepth(root, 0);
  return roots;
}

/** 搜索过滤:命中节点与其全部祖先保留。 */
function filterTree(list: TreeNode[], keyword: string): TreeNode[] {
  const kw = keyword.trim().toLowerCase();
  if (!kw) return list;
  const out: TreeNode[] = [];
  for (const node of list) {
    const children = filterTree(node.children, kw);
    if (node.label.toLowerCase().includes(kw) || children.length > 0) {
      out.push({ ...node, children });
    }
  }
  return out;
}

function collectKeys(list: TreeNode[], into: Set<string> = new Set()): Set<string> {
  for (const node of list) {
    into.add(node.key);
    collectKeys(node.children, into);
  }
  return into;
}

function TreeRow({
  node,
  open,
  selected,
  onToggle,
  onSelect,
}: {
  node: TreeNode;
  open: boolean;
  selected: boolean;
  onToggle: () => void;
  onSelect: () => void;
}) {
  const Icon = KIND_ICON[node.kind] ?? CircleDashed;
  return (
    <div
      className={`flex items-center gap-1 rounded-md pr-1 text-sm hover:bg-slate-100 dark:hover:bg-slate-800 ${
        selected ? 'bg-emerald-500/10' : ''
      }`}
      style={{ paddingLeft: `${node.depth * 14 + 4}px` }}
    >
      {node.children.length > 0 ? (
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
      <button
        type="button"
        title={`${KIND_LABEL[node.kind] ?? node.kind} · ${node.label}(子树 ${node.total} 个发现)`}
        onClick={onSelect}
        className={`flex min-w-0 flex-1 items-center gap-1.5 py-1 text-left ${selected ? 'text-emerald-600 dark:text-emerald-400' : ''}`}
      >
        <Icon className="h-3.5 w-3.5 shrink-0 text-slate-400" aria-hidden="true" />
        <span className="truncate">{node.display}</span>
        {node.critical > 0 && (
          <span className="shrink-0 rounded-full bg-red-500/10 px-1.5 text-xs text-red-600 dark:text-red-400">
            {node.critical}
          </span>
        )}
        {node.high > 0 && (
          <span className="shrink-0 rounded-full bg-orange-500/10 px-1.5 text-xs text-orange-500">{node.high}</span>
        )}
        <span className="ml-auto shrink-0 text-xs tabular-nums text-slate-400">{node.total}</span>
      </button>
    </div>
  );
}

/** 资产树视图:搜索 + 全部资产 + 可折叠树;节点点击切换选中子树(再次点击取消)。 */
export default function AssetTreeView({
  nodes,
  selected,
  onSelect,
  loading,
  truncated,
  droppedKinds,
  findingTotal,
  onRefresh,
}: {
  nodes: FindingAssetNodeRow[];
  selected: string;
  onSelect: (key: string) => void;
  loading: boolean;
  truncated: boolean;
  droppedKinds: string[];
  findingTotal: number;
  onRefresh: () => void;
}) {
  const [keyword, setKeyword] = useState('');
  const [expanded, setExpanded] = useState<Set<string>>(() => new Set());
  const [collapsed, setCollapsed] = useState<Set<string>>(() => new Set());

  const roots = useMemo(() => buildAssetTree(nodes), [nodes]);
  const visible = useMemo(() => filterTree(roots, keyword), [roots, keyword]);
  const searching = keyword.trim() !== '';
  const searchKeys = useMemo(() => (searching ? collectKeys(visible) : null), [searching, visible]);

  const isExpanded = (node: TreeNode) => {
    if (searchKeys) return searchKeys.has(node.key);
    if (expanded.has(node.key)) return true;
    // 顶层默认展开一层,更深层级由用户点开
    return node.depth === 0 && !collapsed.has(node.key);
  };

  const toggle = (node: TreeNode) => {
    const open = isExpanded(node);
    setExpanded((prev) => {
      const next = new Set(prev);
      if (open) next.delete(node.key);
      else next.add(node.key);
      return next;
    });
    setCollapsed((prev) => {
      const next = new Set(prev);
      if (open) next.add(node.key);
      else next.delete(node.key);
      return next;
    });
  };

  const rows: ReactNode[] = [];
  const pushRows = (list: TreeNode[]) => {
    for (const node of list) {
      const open = isExpanded(node);
      rows.push(
        <TreeRow
          key={node.key}
          node={node}
          open={open}
          selected={selected === node.key}
          onToggle={() => toggle(node)}
          onSelect={() => onSelect(selected === node.key ? '' : node.key)}
        />,
      );
      if (open && node.children.length > 0) pushRows(node.children);
    }
  };
  pushRows(visible);

  const emptyHint = loading ? '加载中…' : searching ? '没有匹配的资产' : '当前筛选下没有资产';

  return (
    <div className="flex min-h-0 flex-col gap-2">
      <div className="flex items-center gap-1">
        <div className="relative flex-1">
          <Search className="absolute left-2.5 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
          <input
            type="search"
            value={keyword}
            onChange={(e) => setKeyword(e.target.value)}
            placeholder="搜索资产…"
            aria-label="搜索资产"
            className="input pl-8"
          />
        </div>
        <button
          type="button"
          onClick={onRefresh}
          disabled={loading}
          aria-label="刷新资产树"
          title="刷新资产树"
          className="shrink-0 rounded-md border border-slate-300 p-1.5 text-slate-500 hover:bg-slate-100 disabled:opacity-40 dark:border-slate-700 dark:text-slate-400 dark:hover:bg-slate-800"
        >
          <RefreshCw className={`h-4 w-4 ${loading ? 'animate-spin' : ''}`} />
        </button>
      </div>

      <button
        type="button"
        onClick={() => onSelect('')}
        className={`flex items-center justify-between gap-2 rounded-md px-2 py-1.5 text-left text-sm ${
          selected === '' ? 'bg-emerald-500/10 font-medium text-emerald-600 dark:text-emerald-400' : 'hover:bg-slate-100 dark:hover:bg-slate-800'
        }`}
      >
        <span>全部资产</span>
        <span className="text-xs tabular-nums text-slate-500 dark:text-slate-400">{findingTotal}</span>
      </button>

      <div className="max-h-96 min-h-0 flex-1 overflow-y-auto pr-1">
        <div className="flex flex-col">
          {rows}
          {rows.length === 0 && (
            <p className="px-2 py-8 text-center text-xs text-slate-500 dark:text-slate-400">{emptyHint}</p>
          )}
        </div>
      </div>

      {truncated && (
        <p className="px-1 text-xs text-slate-500 dark:text-slate-400">
          节点过多已整层丢弃:{droppedKinds.map((k) => KIND_LABEL[k] ?? k).join(' / ')} 层的计数已累加进父节点。
        </p>
      )}
    </div>
  );
}
