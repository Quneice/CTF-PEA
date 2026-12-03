// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import AssetDetailSections from "../AssetDetailSections";
import { setApiBase, setApiToken } from "@/lib/api";
import type { Asset } from "@/lib/types";

// 组件契约(设计 §11 详情抽屉三区块):
// - 结构化字段区:os/country/city/asn/org/banner + extra kv 展平
// - 人工标注区:note textarea / tags / importance / asset_status,保存走 PATCH /assets/{id}
// - 来源区:source_type 中文映射 + batch id
function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}

const BASE = "http://127.0.0.1:18787";

function enrichedAsset(): Asset {
  return {
    kind: "service",
    id: 42,
    taskIds: [],
    url: "https://www.example.io/",
    domain: "www.example.io",
    lastSeen: "2026-12-01T10:00:00Z",
    os: "Linux",
    country: "中国",
    city: "杭州",
    asn: "AS4134",
    org: "CHINANET",
    banner: "HTTP/1.1 200 OK, Server: nginx",
    note: "",
    tags: [],
    extra: { cert: "CN=www.example.io", server: "nginx" },
    sourceType: "engine",
    sourceDetail: { engine: "fofa", query: 'domain="example.io"' },
    batchId: "imp_abc",
    createdByBatch: "imp_abc",
  };
}

describe("AssetDetailSections", () => {
  beforeEach(() => {
    setApiBase(BASE);
    setApiToken("t");
  });
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it("渲染结构化字段与 extra kv、来源信息", () => {
    render(<AssetDetailSections asset={enrichedAsset()} />);
    expect(screen.getByText("Linux")).toBeDefined();
    expect(screen.getByText("中国")).toBeDefined();
    expect(screen.getByText("杭州")).toBeDefined();
    expect(screen.getByText("AS4134")).toBeDefined();
    expect(screen.getByText("CHINANET")).toBeDefined();
    // extra kv:cert 与 server 都展开可见
    expect(screen.getByText(/CN=www\.example\.io/)).toBeDefined();
    // 来源区:engine → 中文映射 + 批次号
    expect(screen.getByText(/搜索引擎/)).toBeDefined();
    expect(screen.getByText(/imp_abc/)).toBeDefined();
  });

  it("无增强字段时各区块显示空态不报错", () => {
    render(
      <AssetDetailSections
        asset={{ kind: "root_domain", id: 7, taskIds: [], domain: "plain.io", lastSeen: "2026-12-01" }}
      />,
    );
    expect(screen.getByText(/未标注/)).toBeDefined();
    // 各结构化字段空值统一渲染 "—"(多行)
    expect(screen.getAllByText("—").length).toBeGreaterThan(0);
  });

  it("标注编辑保存走 PATCH /assets/{id},payload 只含改动字段", async () => {
    const fetchMock = vi.fn((_input: RequestInfo | URL, _init?: RequestInit) => Promise.resolve(jsonResponse(200, { ok: true })));
    vi.stubGlobal("fetch", fetchMock);
    const onSaved = vi.fn();
    render(<AssetDetailSections asset={enrichedAsset()} onSaved={onSaved} />);

    fireEvent.change(screen.getByLabelText("备注"), { target: { value: "边界资产" } });
    fireEvent.change(screen.getByLabelText("标签(逗号分隔)"), { target: { value: "web, edge" } });
    fireEvent.click(screen.getByRole("button", { name: "保存标注" }));

    await waitFor(() => expect(onSaved).toHaveBeenCalled());
    const [path, init] = fetchMock.mock.calls[0];
    expect(String(path)).toBe(`${BASE}/api/assets/42`);
    expect(init?.method).toBe("PATCH");
    const body = JSON.parse(String(init?.body));
    expect(body.note).toBe("边界资产");
    expect(body.tags).toEqual(["web", "edge"]);
    // 未改动的 importance/asset_status 传 null(= 不改)
    expect(body.importance).toBeNull();
    expect(body.asset_status).toBeNull();
  });

  it("importance/status 选择后保存 payload 带所选值", async () => {
    const fetchMock = vi.fn((_input: RequestInfo | URL, _init?: RequestInit) => Promise.resolve(jsonResponse(200, { ok: true })));
    vi.stubGlobal("fetch", fetchMock);
    render(<AssetDetailSections asset={enrichedAsset()} />);

    fireEvent.change(screen.getByLabelText("重要性"), { target: { value: "high" } });
    fireEvent.change(screen.getByLabelText("存活状态"), { target: { value: "offline" } });
    fireEvent.click(screen.getByRole("button", { name: "保存标注" }));

    await waitFor(() => expect(fetchMock.mock.calls.length).toBeGreaterThan(0));
    const init0 = fetchMock.mock.calls[0]?.[1] as RequestInit | undefined;
    const body = JSON.parse(String(init0?.body));
    expect(body.importance).toBe("high");
    expect(body.asset_status).toBe("offline");
  });
});
