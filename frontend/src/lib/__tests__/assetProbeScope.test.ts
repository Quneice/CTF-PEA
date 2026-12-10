import { describe, expect, it } from "vitest";
import { buildProbeScope, type ProbeScopeInput } from "@/lib/assetProbeScope";
import { EMPTY_ASSET_FILTERS, type AssetFilters } from "@/stores/useAssetsStore";
import type { AssetTreeNode } from "@/lib/types";

function filters(patch: Partial<AssetFilters> = {}): AssetFilters {
  return { ...EMPTY_ASSET_FILTERS, ...patch };
}

function base(patch: Partial<ProbeScopeInput> = {}): ProbeScopeInput {
  return {
    selected: [],
    isCompanyTab: false,
    kind: "ip",
    appliedDsl: "",
    filters: filters(),
    matched: 0,
    treeKeyword: "",
    treeNodes: [],
    ...patch,
  };
}

function nodes(): AssetTreeNode[] {
  return [
    { key: "a:1", kind: "ip", label: "10.0.0.1", assetId: 1 },
    { key: "a:2", parent: "a:1", kind: "service", label: "nginx", assetId: 2 },
    { key: "a:3", kind: "ip", label: "10.0.0.3", assetId: 3 },
    { key: "c:1", kind: "company", label: "示例公司" },
  ];
}

describe("buildProbeScope", () => {
  it("carries the structured filter bar into the probe DSL", () => {
    const scope = buildProbeScope(
      base({
        appliedDsl: "port==443",
        filters: filters({ onlineStatus: "offline", companyId: 7 }),
        matched: 12,
      }),
    );
    expect(scope?.request).toEqual({
      type: "ip",
      dsl: '(port==443) AND online_status=="offline" AND company_id=7',
    });
    expect(scope?.label).toBe("当前筛选命中的 12 项IP资产");
  });

  it("uses only the current tab when nothing is filtered", () => {
    const scope = buildProbeScope(base({ matched: 40 }));
    expect(scope?.request).toEqual({ type: "ip" });
    expect(scope?.label).toContain("全部 40 项资产");
  });

  it("prefers explicit selection over filters", () => {
    const scope = buildProbeScope(
      base({ selected: [3, 4], appliedDsl: "port==443", filters: filters({ onlineStatus: "offline" }) }),
    );
    expect(scope?.request).toEqual({ ids: [3, 4] });
  });

  it("probes all assets only on the company tab", () => {
    const scope = buildProbeScope(base({ isCompanyTab: true, appliedDsl: "port==443" }));
    expect(scope?.request).toEqual({ all: true });
  });

  it("narrows to the rows matched by the in-tree keyword search", () => {
    const scope = buildProbeScope(base({ treeKeyword: "10.0.0", treeNodes: nodes() }));
    // 命中的 IP 行保留;未命中的 service 子行不在探活范围内。
    expect(scope?.request).toEqual({ ids: [1, 3] });
    expect(scope?.label).toBe("树内搜索命中的 2 项资产");
  });

  it("keeps matched descendants and their ancestors when the child matches", () => {
    const scope = buildProbeScope(base({ treeKeyword: "nginx", treeNodes: nodes() }));
    expect(scope?.request).toEqual({ ids: [1, 2] });
  });

  it("returns null when the in-tree keyword matches no asset", () => {
    expect(buildProbeScope(base({ treeKeyword: "不存在" }))).toBeNull();
  });
});
