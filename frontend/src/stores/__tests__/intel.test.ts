import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useIntelStore } from "../useIntelStore";

function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}

function rawIntel(overrides: Record<string, unknown> = {}) {
  return {
    id: 1,
    company_id: null,
    task_id: 7,
    intel_type: "api_key",
    title: "API Key · sk_l***ef",
    value: "sk_live_1234567890abcdef",
    normalized_value: "sk_live_1234567890abcdef",
    attributes: '{"context":"cfg.apiKey = ...","job_id":"j1"}',
    source: "traffic_scan",
    source_url: "https://acme.test/app.js",
    confidence: 0.9,
    sensitivity: "high",
    related_asset_id: 3,
    status: "suspected",
    collected_at: "2026-12-13T10:00:00Z",
    sources: [],
    ...overrides,
  };
}

const fetchMock = vi.fn<typeof fetch>();

beforeEach(() => {
  vi.stubGlobal("fetch", fetchMock);
  fetchMock.mockReset();
  useIntelStore.getState().reset();
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("useIntelStore", () => {
  it("load 映射行并按筛选拼查询参数", async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse(200, { items: [rawIntel()], total: 1, counts: { api_key: 1 } }));
    useIntelStore.setState({ typeFilter: "api_key", query: "sk" });
    await useIntelStore.getState().load();

    const state = useIntelStore.getState();
    expect(state.items).toHaveLength(1);
    expect(state.items[0].intelType).toBe("api_key");
    expect(state.items[0].sourceUrl).toBe("https://acme.test/app.js");
    expect(state.items[0].attributes?.context).toBe("cfg.apiKey = ...");
    expect(state.counts.api_key).toBe(1);
    expect(state.total).toBe(1);

    const url = String(fetchMock.mock.calls[0][0]);
    expect(url).toContain("/api/intel-items?");
    expect(url).toContain("intel_type=api_key");
    expect(url).toContain("q=sk");
    expect(url).toContain("limit=25");
  });

  it("updateStatus 发 PATCH 并刷新列表", async () => {
    fetchMock
      .mockResolvedValueOnce(jsonResponse(200, { ok: true }))
      .mockResolvedValueOnce(jsonResponse(200, { items: [rawIntel({ status: "confirmed" })], total: 1, counts: { api_key: 1 } }));
    const ok = await useIntelStore.getState().updateStatus(1, "confirmed");
    expect(ok).toBe(true);
    const init = fetchMock.mock.calls[0][1] as RequestInit;
    expect(fetchMock.mock.calls[0][0]).toBe("/api/intel-items/1");
    expect(init.method).toBe("PATCH");
    expect(init.body).toBe(JSON.stringify({ status: "confirmed" }));
    expect(useIntelStore.getState().items[0].status).toBe("confirmed");
  });


  it("并发加载时丢弃过期响应", async () => {
    let resolveFirst!: (r: Response) => void;
    let resolveSecond!: (r: Response) => void;
    const first = new Promise<Response>((resolve) => { resolveFirst = resolve; });
    const second = new Promise<Response>((resolve) => { resolveSecond = resolve; });
    fetchMock.mockReturnValueOnce(first).mockReturnValueOnce(second);

    const p1 = useIntelStore.getState().load();
    const p2 = useIntelStore.getState().load();
    resolveSecond(jsonResponse(200, { items: [rawIntel({ id: 2 })], total: 1, counts: { api_key: 1 } }));
    await p2;
    resolveFirst(jsonResponse(200, { items: [rawIntel({ id: 1 })], total: 1, counts: { api_key: 1 } }));
    await p1;

    expect(useIntelStore.getState().items[0].id).toBe(2);
  });

  it("loadScanState / toggleScan 更新开关", async () => {
    fetchMock
      .mockResolvedValueOnce(jsonResponse(200, { enabled: true, cursor: 12 }))
      .mockResolvedValueOnce(jsonResponse(200, { ok: true, enabled: false }));
    await useIntelStore.getState().loadScanState();
    expect(useIntelStore.getState().scanEnabled).toBe(true);
    expect(useIntelStore.getState().scanCursor).toBe(12);
    await useIntelStore.getState().toggleScan();
    expect(useIntelStore.getState().scanEnabled).toBe(false);
    const init = fetchMock.mock.calls[1][1] as RequestInit;
    expect(init.method).toBe("PUT");
  });
});
