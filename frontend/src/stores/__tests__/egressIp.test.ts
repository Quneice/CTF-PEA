// useEgressIpStore — GET /api/egress/ip 契约：
// {ok, ip?, route, route_label, via?, latency_ms, checked_at, error?}
import { beforeEach, describe, expect, it, vi } from "vitest";
import { setApiBase } from "../../lib/api";
import { mapEgressIp, useEgressIpStore } from "../useEgressIpStore";

const BASE = "http://api.test";
const fetchMock = vi.fn<typeof fetch>();

function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}

beforeEach(() => {
  fetchMock.mockReset();
  vi.stubGlobal("fetch", fetchMock);
  setApiBase(BASE);
  useEgressIpStore.setState({ data: null, loading: false, error: null });
});

describe("mapEgressIp", () => {
  it("maps snake_case and defaults", () => {
    expect(mapEgressIp(null)).toEqual({
      ok: false,
      ip: "",
      route: "unknown",
      routeLabel: "",
      via: "",
      latencyMs: 0,
      checkedAt: "",
      error: "",
    });
    expect(
      mapEgressIp({
        ok: true,
        ip: "1.2.3.4",
        route: "capture_global",
        route_label: "流量捕获 → 全局代理",
        via: "http",
        latency_ms: 42,
        checked_at: "2026-12-11T17:00:00+08:00",
        error: "",
      }),
    ).toMatchObject({
      ok: true,
      ip: "1.2.3.4",
      route: "capture_global",
      routeLabel: "流量捕获 → 全局代理",
      latencyMs: 42,
    });
  });
});

describe("useEgressIpStore.refresh", () => {
  it("loads the current egress snapshot", async () => {
    fetchMock.mockResolvedValueOnce(
      jsonResponse(200, {
        ok: true,
        ip: "155.254.105.126",
        route: "global",
        route_label: "全局代理",
        via: "http",
        latency_ms: 320,
        checked_at: "2026-12-11T17:00:00+08:00",
        error: "",
      }),
    );
    await useEgressIpStore.getState().refresh();
    const state = useEgressIpStore.getState();
    expect(state.loading).toBe(false);
    expect(state.error).toBeNull();
    expect(state.data).toMatchObject({ ok: true, ip: "155.254.105.126", route: "global", routeLabel: "全局代理", latencyMs: 320 });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(String(fetchMock.mock.calls[0][0])).toBe(BASE + "/api/egress/ip");
  });

  it("surfaces backend errors", async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse(500, { error: "探测服务不可用" }));
    await useEgressIpStore.getState().refresh();
    const state = useEgressIpStore.getState();
    expect(state.loading).toBe(false);
    expect(state.data).toBeNull();
    expect(state.error).toBe("探测服务不可用");
  });
});
