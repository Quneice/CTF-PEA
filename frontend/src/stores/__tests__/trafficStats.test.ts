// useTrafficStatsStore — GET /api/traffic/stats 契约：
// {enabled, proxy, count, hosts, endpoints, first_ts, last_ts, duration_seconds,
//  req_bytes, resp_bytes, total_bytes, protocols[], methods[], addresses[], address_total}
import { beforeEach, describe, expect, it, vi } from "vitest";
import { setApiBase } from "../../lib/api";
import { mapTrafficStats, trafficStatsQueryParams, useTrafficStatsStore } from "../useTrafficStatsStore";
import type { TrafficFilters } from "../useTrafficStore";

const BASE = "http://api.test";
const fetchMock = vi.fn<typeof fetch>();

const EMPTY: TrafficFilters = {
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
  vi.stubGlobal("fetch", fetchMock);
  setApiBase(BASE);
  useTrafficStatsStore.getState().reset();
});

describe("trafficStatsQueryParams", () => {
  it("includes only non-empty filters and task scope", () => {
    const q = trafficStatsQueryParams("42", {
      ...EMPTY,
      host: "10.0.0.1",
      path: "/api",
      status: "2xx",
      respMin: "10",
    });
    const p = new URLSearchParams(q);
    expect(p.get("task_id")).toBe("42");
    expect(p.get("host")).toBe("10.0.0.1");
    expect(p.get("path")).toBe("/api");
    expect(p.get("status")).toBe("2xx");
    expect(p.get("resp_min")).toBe("10");
    expect(p.has("method")).toBe(false);
    expect(p.has("resp_max")).toBe(false);
  });
});

describe("mapTrafficStats", () => {
  it("maps snake_case and defaults", () => {
    const stats = mapTrafficStats(RAW);
    expect(stats).toMatchObject({
      enabled: true,
      count: 3,
      hosts: 2,
      endpoints: 3,
      durationSeconds: 10,
      totalBytes: 40,
      addressTotal: 2,
    });
    expect(stats.protocols).toEqual([
      { name: "https", requests: 2, bytes: 33 },
      { name: "http", requests: 1, bytes: 7 },
    ]);
    expect(stats.methods).toEqual([
      { name: "GET", requests: 2 },
      { name: "POST", requests: 1 },
    ]);
    expect(stats.addresses).toEqual([{ host: "10.0.0.1", requests: 2, bytes: 33, endpoints: 2, lastTs: 1005 }]);

    const empty = mapTrafficStats({});
    expect(empty).toMatchObject({ enabled: false, count: 0, protocols: [], methods: [], addresses: [] });
  });
});

describe("useTrafficStatsStore.load", () => {
  it("fetches and maps the aggregate", async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse(200, RAW));
    await useTrafficStatsStore.getState().load("42", { ...EMPTY, host: "10.0.0.1" });

    const state = useTrafficStatsStore.getState();
    expect(state.loading).toBe(false);
    expect(state.error).toBeNull();
    expect(state.stats?.count).toBe(3);
    const url = String(fetchMock.mock.calls[0][0]);
    expect(url).toBe(BASE + "/api/traffic/stats?task_id=42&host=10.0.0.1");
  });

  it("keeps the previous snapshot and surfaces the error", async () => {
    useTrafficStatsStore.setState({ stats: mapTrafficStats(RAW) });
    fetchMock.mockResolvedValueOnce(jsonResponse(500, { error: "统计失败" }));
    await useTrafficStatsStore.getState().load(null, EMPTY);

    const state = useTrafficStatsStore.getState();
    expect(state.loading).toBe(false);
    expect(state.error).toBe("统计失败");
    expect(state.stats?.count).toBe(3);
  });
});
