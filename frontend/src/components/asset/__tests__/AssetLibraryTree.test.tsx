import { describe, expect, it } from "vitest";
import { buildAssetLibraryTree } from "../AssetLibraryTree";

describe("buildAssetLibraryTree", () => {
  it("按 parent 组装 IP → service → endpoint 森林", () => {
    const roots = buildAssetLibraryTree([
      { key: "a:1", kind: "ip", label: "10.0.0.5" },
      { key: "a:2", parent: "a:1", kind: "service", label: "https://10.0.0.5" },
      { key: "a:3", parent: "a:2", kind: "endpoint", label: "/admin" },
      { key: "a:4", kind: "ip", label: "10.0.0.6" },
    ]);
    expect(roots.map((n) => n.key)).toEqual(["a:1", "a:4"]);
    expect(roots[0].children[0].key).toBe("a:2");
    expect(roots[0].children[0].children[0]).toMatchObject({ key: "a:3", depth: 2 });
  });

  it("父节点缺失时把节点提升为根,不丢子树", () => {
    const roots = buildAssetLibraryTree([
      { key: "a:2", parent: "a:missing", kind: "service", label: "svc" },
    ]);
    expect(roots).toHaveLength(1);
    expect(roots[0].key).toBe("a:2");
  });
});
