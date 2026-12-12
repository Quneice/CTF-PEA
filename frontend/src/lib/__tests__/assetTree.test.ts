import { describe, expect, it } from "vitest";
import { buildAssetLibraryTree, filterAssetLibraryTree, selectAllFilteredAssetIds } from "@/lib/assetTree";
import type { AssetTreeNode } from "@/lib/types";

function nodes(): AssetTreeNode[] {
  return [
    { key: "c:1", kind: "company", label: "示例公司" },
    { key: "a:1", parent: "c:1", kind: "root_domain", label: "example.com", assetId: 1, matched: false },
    { key: "a:2", parent: "a:1", kind: "subdomain", label: "app.example.com", assetId: 2, matched: true },
    { key: "a:3", parent: "a:2", kind: "service", label: "https://app.example.com", assetId: 3, matched: true },
    { key: "a:4", parent: "a:2", kind: "service", label: "https://api.example.com", assetId: 4, matched: false },
  ];
}

describe("filterAssetLibraryTree", () => {
  it("onlyVuln 只保留有漏洞的子树与其祖先", () => {
    const roots = buildAssetLibraryTree([
      { key: "c:1", kind: "company", label: "示例公司", findings: 1 },
      { key: "a:1", parent: "c:1", kind: "ip", label: "121.229.168.64", assetId: 1, findings: 1, critical: 1 },
      { key: "a:2", parent: "c:1", kind: "ip", label: "10.0.0.2", assetId: 2 },
    ]);
    const filtered = filterAssetLibraryTree(roots, "", true);
    expect(filtered.map((n) => n.key)).toEqual(["c:1"]);
    expect(filtered[0].children.map((n) => n.key)).toEqual(["a:1"]);
    expect(filterAssetLibraryTree(roots, "10.0.0.2", true)).toEqual([]);
  });
});

describe("selectAllFilteredAssetIds", () => {
  it("selects only assets the active filter matched, never context ancestors", () => {
    expect(selectAllFilteredAssetIds(nodes(), "")).toEqual([2, 3]);
  });

  it("narrows to the labels matched by the in-tree keyword", () => {
    // 只取标签直接命中的资产;作为上下文显示的父行不计入。
    expect(selectAllFilteredAssetIds(nodes(), "api.example.com")).toEqual([4]);
    expect(selectAllFilteredAssetIds(nodes(), "example.com")).toEqual([1, 2, 3, 4]);
  });

  it("returns an empty list when nothing is selected by the keyword", () => {
    expect(selectAllFilteredAssetIds(nodes(), "不存在")).toEqual([]);
  });
});
