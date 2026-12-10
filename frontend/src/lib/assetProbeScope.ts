import type { AssetKind, AssetTreeNode } from "@/lib/types";
import { ASSET_KIND_LABEL } from "@/lib/assetMappers";
import { filterTreeAssetIds } from "@/lib/assetTree";
import {
  buildAssetQueryDsl,
  type AssetFilters,
  type AssetProbeRequest,
} from "@/stores/useAssetsStore";

export interface ProbeScopeInput {
  /** 已勾选的资产 id(优先于任何筛选) */
  selected: number[];
  isCompanyTab: boolean;
  kind: AssetKind;
  /** 已提交的 DSL 输入 */
  appliedDsl: string;
  filters: AssetFilters;
  /** 当前筛选的命中总数(树头部「匹配 N」) */
  matched: number;
  /** 资产树内搜索框的值(纯前端标签筛选) */
  treeKeyword: string;
  /** 后端按 type+DSL+结构化筛选返回的树节点 */
  treeNodes: AssetTreeNode[];
}

export interface ProbeScope {
  request: AssetProbeRequest;
  label: string;
}

/**
 * 把「探活」的范围收敛到当前视图:
 * 勾选 > 树内搜索命中的行 > DSL + 结构化筛选 > 当前页签。
 *
 * 树内搜索只在前端生效,因此用命中的资产 id 驱动;其余筛选与服务端
 * 列表/树使用同一份 DSL,避免探活范围大于用户当前看到的范围。
 */
export function buildProbeScope(input: ProbeScopeInput): ProbeScope | null {
  const { selected, isCompanyTab, kind, appliedDsl, filters, matched, treeKeyword, treeNodes } = input;
  if (selected.length > 0) {
    return { request: { ids: [...selected] }, label: `已选 ${selected.length} 项资产` };
  }
  if (isCompanyTab) {
    return { request: { all: true }, label: "全部资产" };
  }
  const keyword = treeKeyword.trim();
  if (keyword) {
    const ids = filterTreeAssetIds(treeNodes, keyword);
    if (ids.length === 0) return null;
    return { request: { ids }, label: `树内搜索命中的 ${ids.length} 项资产` };
  }
  const kindLabel = ASSET_KIND_LABEL[kind] ?? kind;
  const dsl = buildAssetQueryDsl(appliedDsl, filters);
  if (dsl) {
    return { request: { type: kind, dsl }, label: `当前筛选命中的 ${matched} 项${kindLabel}资产` };
  }
  return { request: { type: kind }, label: `当前「${kindLabel}」页签的全部 ${matched} 项资产` };
}
