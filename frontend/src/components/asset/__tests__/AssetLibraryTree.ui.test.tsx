// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach } from "vitest";
import { describe, expect, it, vi } from "vitest";

afterEach(cleanup);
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

  it("shows the type-specific summary and keeps one cell per column", () => {
    render(
      tree({
        nodes: [
          {
            key: "a:1",
            kind: "root_domain",
            label: "example.com",
            assetId: 1,
            summary: "ICP 京ICP备123号",
            services: 3,
            endpoints: 5,
          },
        ],
      }),
    );
    expect(screen.getByText(/ICP 京ICP备123号/)).toBeTruthy();
    expect(screen.getAllByRole("cell")).toHaveLength(screen.getAllByRole("columnheader").length);
  });

  it("shows the acquired privilege and exploitation method on the asset row", () => {
    render(
      tree({
        nodes: [
          {
            key: "a:1",
            kind: "ip",
            label: "1.116.37.233",
            assetId: 1,
            privilegeCount: 2,
            privilegeSummary: "root@root · ssh(定时任务 RCE)",
            footholdCount: 1,
            accessPathCount: 1,
          },
        ],
      }),
    );
    expect(screen.getByText(/权限 root@root/)).toBeTruthy();
    expect(screen.getByText(/据 1/)).toBeTruthy();
  });

  it("renders the internal network as a dropdown under its external entry", () => {
    const internalLabel = "内网 · 生产内网 (10.20.30.0/24)";
    render(
      tree({
        nodes: [
          { key: "a:1", kind: "ip", label: "203.0.113.10", assetId: 1, networkPosition: "external" },
          {
            key: "p:1",
            parent: "a:1",
            kind: "segment",
            label: internalLabel,
            networkPosition: "internal",
            pivotKind: "socks5",
            summary: "经 203.0.113.10 · socks5 隧道",
          },
          { key: "a:2", parent: "p:1", kind: "ip", label: "10.20.30.40", assetId: 2, matched: true },
        ],
      }),
    );
    fireEvent.click(screen.getByRole("button", { name: "203.0.113.10" }));
    expect(screen.getByRole("button", { name: internalLabel })).toBeTruthy();
    expect(screen.queryByLabelText(`选择资产 ${internalLabel}`)).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: internalLabel }));
    expect(screen.getByText("10.20.30.40")).toBeTruthy();
    expect(screen.getByText(/socks5 隧道/)).toBeTruthy();
  });

  it("page select-all skips context ancestors that do not match the filter", () => {
    const onToggleSelectAll = vi.fn();
    render(
      tree({
        nodes: [
          { key: "a:1", kind: "ip", label: "10.0.0.1", assetId: 1, matched: false },
          { key: "a:2", parent: "a:1", kind: "service", label: "http://10.0.0.1:80", assetId: 2, matched: true },
        ],
        onToggleSelectAll,
      }),
    );
    fireEvent.click(screen.getByRole("button", { name: "10.0.0.1" })); // 展开 IP 才看得到子服务
    fireEvent.click(screen.getByLabelText("全选本页资产"));
    expect(onToggleSelectAll).toHaveBeenCalledWith([2]);
  });

  it("selects every filtered asset, not just the current page", () => {
    const onToggleSelectAll = vi.fn();
    render(
      tree({
        nodes: [
          { key: "a:1", kind: "ip", label: "10.0.0.1", assetId: 1, matched: true },
          { key: "a:2", kind: "ip", label: "10.0.0.2", assetId: 2, matched: false },
          { key: "a:3", kind: "ip", label: "10.0.0.3", assetId: 3, matched: true },
        ],
        onToggleSelectAll,
      }),
    );
    fireEvent.click(screen.getByRole("button", { name: "全选筛选结果 (2)" }));
    expect(onToggleSelectAll).toHaveBeenCalledWith([1, 3]);
  });

  it("reports keyword edits to the page so the probe scope can follow", () => {
    const onKeywordChange = vi.fn();
    render(tree({ nodes: roots(2), keyword: "", onKeywordChange }));
    fireEvent.change(screen.getByPlaceholderText("树内搜索标签…"), { target: { value: "10.0" } });
    expect(onKeywordChange).toHaveBeenCalledWith("10.0");
  });

  it("marks assets with findings and filters to vulnerable only", () => {
    render(
      tree({
        nodes: [
          { key: "a:1", kind: "ip", label: "121.229.168.64", assetId: 1, findings: 2, critical: 1, high: 1 },
          { key: "a:2", kind: "ip", label: "10.0.0.2", assetId: 2 },
        ],
      }),
    );
    expect(screen.getByTitle("漏洞 2：严重 1 · 高危 1 · 中危 0 · 低危 0")).toBeTruthy();
    fireEvent.click(screen.getByLabelText("只看有漏洞的资产"));
    expect(screen.getByText("121.229.168.64")).toBeTruthy();
    expect(screen.queryByText("10.0.0.2")).toBeNull();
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
