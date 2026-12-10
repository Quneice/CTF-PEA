import type { AssetTreeNode } from '@/lib/types';

/** 资产树渲染节点:后端扁平节点(parent key)组装后的树节点。 */
export interface TreeNode extends AssetTreeNode {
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

/** 树内标签搜索:保留标签命中的节点,以及需要展示命中后代的祖先。 */
export function filterAssetLibraryTree(nodes: TreeNode[], keyword: string): TreeNode[] {
  const kw = keyword.trim().toLowerCase();
  if (!kw) return nodes;
  const out: TreeNode[] = [];
  for (const n of nodes) {
    const children = filterAssetLibraryTree(n.children, kw);
    if (n.label.toLowerCase().includes(kw) || children.length > 0) {
      out.push({ ...n, children });
    }
  }
  return out;
}

/**
 * 「全选筛选结果」:只取服务端标记为命中的资产(跨分页),不会把树上作为
 * 上下文显示的祖先/结构性后代一起选中。树内搜索优先,只取标签直接命中的行。
 */
export function selectAllFilteredAssetIds(nodes: AssetTreeNode[], keyword: string): number[] {
  const kw = keyword.trim().toLowerCase();
  const out: number[] = [];
  for (const n of nodes) {
    if (!n.assetId) continue;
    const matched = kw ? n.label.toLowerCase().includes(kw) : n.matched === true;
    if (matched) out.push(n.assetId);
  }
  return out;
}

/**
 * 当前树内搜索实际展示的资产 id(跨分页全量)。
 * 探活用它把范围收窄到用户眼前看到的目标,而不是整个页签。
 */
export function filterTreeAssetIds(nodes: AssetTreeNode[], keyword: string): number[] {
  const kw = keyword.trim().toLowerCase();
  const roots = buildAssetLibraryTree(nodes);
  const visible = kw ? filterAssetLibraryTree(roots, kw) : roots;
  const out: number[] = [];
  const walk = (list: TreeNode[]) => {
    for (const n of list) {
      if (n.assetId) out.push(n.assetId);
      walk(n.children);
    }
  };
  walk(visible);
  return out;
}
