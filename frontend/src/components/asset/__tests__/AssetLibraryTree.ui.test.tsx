// @vitest-environment jsdom
import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import type { AssetTreeNode } from "@/lib/types";
import AssetLibraryTree, { flattenTreeRows } from "../AssetLibraryTree";

function roots(count: number): AssetTreeNode[] {
  return Array.from({ length: count }, (_, i) => ({
    key: `a:${i + 1}`,
    kind: "ip",
    label: `10.0.0.${i + 1}`,
    assetId: i + 1,
  }));
}

function tree(props: Partial<React.ComponentProps<typeof AssetLibraryTree>> = {}) {
  return (
    <AssetLibraryTree
      nodes={[]}
      loading={false}
      error={null}
      matched={0}
      total={0}
      selectedIds={[]}
      onToggleSelect={() => {}}
      onToggleSelectAll={() => {}}
      onOpenDetail={() => {}}
      {...props}
    />
  );
}

describe("AssetLibraryTree pagination and labels", () => {
  it("renders at most one page of rows and pages the rest", () => {
    render(tree({ nodes: roots(250), matched: 250, total: 250 }));
    expect(screen.getAllByLabelText(/^选择资产/)).toHaveLength(200);
    expect(screen.getByText("第 1 / 2 页")).toBeTruthy();
    fireEvent.click(screen.getByLabelText("下一页"));
    expect(screen.getAllByLabelText(/^选择资产/)).toHaveLength(50);
    expect(screen.getByText("第 2 / 2 页")).toBeTruthy();
  });

  it("clicking a parent label expands instead of opening the detail drawer", () => {
    const onOpenDetail = vi.fn();
    render(
      tree({
        nodes: [
          { key: "a:1", kind: "ip", label: "10.0.0.1", assetId: 1 },
          { key: "a:2", parent: "a:1", kind: "service", label: "ssh", assetId: 2 },
        ],
        onOpenDetail,
      }),
    );
    fireEvent.click(screen.getByRole("button", { name: "10.0.0.1" }));
    expect(onOpenDetail).not.toHaveBeenCalled();
    expect(screen.getByText("ssh")).toBeTruthy();
  });

  it("flattenTreeRows respects collapsed nodes", () => {
    const roots = [
      {
        key: "a:1",
        kind: "ip" as const,
        label: "ip",
        assetId: 1,
        depth: 0,
        children: [{ key: "a:2", kind: "service" as const, label: "svc", assetId: 2, depth: 1, children: [] }],
      },
    ];
    expect(flattenTreeRows(roots, () => false).map((n) => n.key)).toEqual(["a:1"]);
    expect(flattenTreeRows(roots, () => true).map((n) => n.key)).toEqual(["a:1", "a:2"]);
  });
});
