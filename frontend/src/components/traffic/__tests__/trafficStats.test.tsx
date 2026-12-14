// @vitest-environment jsdom
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import TrafficStats from "../TrafficStats";
import { useTrafficStatsStore, mapTrafficStats } from "@/stores/useTrafficStatsStore";
import { useTrafficStore } from "@/stores/useTrafficStore";

const fetchMock = vi.fn<typeof fetch>();

const FILTERS = {
  host: "",
  method: "",
  q: "",
  body: "",
  path: "",
  status: "",
  respMin: "",
  respMax: "",
};

const RAW = {
  enabled: true,
  proxy: "http://127.0.0.1:18888",
  count: 3,
  hosts: 2,
  endpoints: 3,
  first_ts: 1000,
  last_ts: 1010,
  duration_seconds: 10,
  req_bytes: 14,
  resp_bytes: 26,
  total_bytes: 40,
  protocols: [
    { name: "https", requests: 2, bytes: 33 },
    { name: "http", requests: 1, bytes: 7 },
  ],
  methods: [
    { name: "GET", requests: 2 },
    { name: "POST", requests: 1 },
  ],
  addresses: [{ host: "10.0.0.1", requests: 2, bytes: 33, endpoints: 2, last_ts: 1005 }],
  address_total: 2,
};

function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}

beforeEach(() => {
  fetchMock.mockReset();
  fetchMock.mockResolvedValue(jsonResponse(200, RAW));
  vi.stubGlobal("fetch", fetchMock);
  useTrafficStore.setState({ taskId: null, filters: FILTERS });
  useTrafficStatsStore.setState({ stats: mapTrafficStats(RAW), loading: false, error: null });
});

afterEach(() => {
  cleanup();
  useTrafficStatsStore.getState().reset();
});

describe("TrafficStats", () => {
  it("renders the KPI row, protocol split and address table", async () => {
    render(<TrafficStats />);

    expect(screen.getByText("10s")).toBeTruthy();
    expect(screen.getByText("40 B")).toBeTruthy();
    expect(screen.getByText("包数（请求）")).toBeTruthy();
    expect(screen.getByText("端点数量")).toBeTruthy();

    // Protocol legend carries identity without relying on color alone.
    expect(screen.getByText("https")).toBeTruthy();
    expect(screen.getByText("http")).toBeTruthy();

    expect(screen.getByText("10.0.0.1")).toBeTruthy();
    expect(screen.getByText("GET")).toBeTruthy();
    expect(screen.getByText("POST")).toBeTruthy();

    await waitFor(() => expect(fetchMock).toHaveBeenCalled());
    expect(String(fetchMock.mock.calls[0][0])).toContain("/api/traffic/stats?");
  });

  it("shows the empty state when the filter matches nothing", () => {
    fetchMock.mockReturnValue(new Promise(() => {}));
    useTrafficStatsStore.setState({ stats: mapTrafficStats({}), loading: false, error: null });
    render(<TrafficStats />);
    expect(screen.getByText(/当前筛选下没有流量/)).toBeTruthy();
  });

  it("shows a load error", () => {
    fetchMock.mockReturnValue(new Promise(() => {}));
    useTrafficStatsStore.setState({ stats: null, loading: false, error: "统计失败" });
    render(<TrafficStats />);
    expect(screen.getByText("统计失败")).toBeTruthy();
  });
});
