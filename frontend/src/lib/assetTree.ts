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

/**
 * 树内筛选:标签搜索保留命中节点及其祖先;onlyVuln=true 时只保留带漏洞的
 * 节点(后端已按子树聚合 findings,祖先会因后代有漏洞而保留)。
 */
export function filterAssetLibraryTree(nodes: TreeNode[], keyword: string, onlyVuln = false): TreeNode[] {
  const kw = keyword.trim().toLowerCase();
  if (!kw && !onlyVuln) return nodes;
  const out: TreeNode[] = [];
  for (const n of nodes) {
    const children = filterAssetLibraryTree(n.children, keyword, onlyVuln);
    if (!onlyVuln || (n.findings ?? 0) > 0) {
      if (!kw || n.label.toLowerCase().includes(kw) || children.length > 0) {
        out.push({ ...n, children });
      }
    }
  }
  return out;
}

/**
 * 行是否属于当前筛选/搜索的命中项。为了展示层级而带出的祖先(例如筛离线
 * 服务时出现的在线 IP)不算命中,批量删除绝不能选中它们。
 */
export function isTreeHit(node: AssetTreeNode, keyword: string): boolean {
  if (!node.assetId) return false;
  const kw = keyword.trim().toLowerCase();
  return kw ? node.label.toLowerCase().includes(kw) : node.matched === true;
}

/**
 * 「全选筛选结果」:只取服务端标记为命中的资产(跨分页),不会把树上作为
 * 上下文显示的祖先/结构性后代一起选中。树内搜索优先,只取标签直接命中的行。
 */
export function selectAllFilteredAssetIds(nodes: AssetTreeNode[], keyword: string): number[] {
  const out: number[] = [];
  for (const n of nodes) {
    if (n.assetId && isTreeHit(n, keyword)) out.push(n.assetId);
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
