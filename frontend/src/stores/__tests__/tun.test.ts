import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { setApiBase, setApiToken } from "@/lib/api";
import { useTunStore } from "../useTunStore";

const BASE = "http://127.0.0.1:18787";

function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}

const ACTIVE = {
  supported: true,
  enabled: true,
  state: "active",
  mihomo_path: "C:/bin/mihomo.exe",
  mihomo_version: "v1.19.14",
  wintun_ok: true,
  helper_pid: 66,
  mihomo_pid: 55,
  dns_addr: "127.0.0.1:1053",
  upstream_proxy: "http://***@1.2.3.4:8080",
  rules_summary: { exempt_proxy_endpoints: 3, exempt_local_proxy_procs: 1, exempt_llm_hosts: 2 },
};

const DISABLED = { ...ACTIVE, enabled: false, state: "disabled", helper_pid: 0, mihomo_pid: 0 };

describe("useTunStore", () => {
  beforeEach(() => {
    setApiBase(BASE);
    setApiToken("t");
    useTunStore.getState().reset();
  });
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("load maps GET /api/tun/status", async () => {
    const fetchMock = vi.fn((input: RequestInfo | URL) => {
      if (String(input).endsWith("/api/tun/status")) return Promise.resolve(jsonResponse(200, ACTIVE));
      return Promise.resolve(jsonResponse(404, {}));
    });
    vi.stubGlobal("fetch", fetchMock);
    await useTunStore.getState().load();
    const state = useTunStore.getState();
    expect(state.loading).toBe(false);
    expect(state.error).toBeNull();
    expect(state.status?.state).toBe("active");
    expect(state.status?.mihomo_pid).toBe(55);
    expect(state.status?.rules_summary.exempt_llm_hosts).toBe(2);
  });

  it("enable posts /api/tun/enable and stores active status", async () => {
    const fetchMock = vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
      if (String(input).endsWith("/api/tun/enable") && init?.method === "POST") return Promise.resolve(jsonResponse(200, ACTIVE));
      return Promise.resolve(jsonResponse(404, {}));
    });
    vi.stubGlobal("fetch", fetchMock);
    const status = await useTunStore.getState().enable();
    expect(status.state).toBe("active");
    expect(useTunStore.getState().status?.state).toBe("active");
    expect(useTunStore.getState().busy).toBe(false);
    expect(fetchMock.mock.calls.some(([p, i]) => String(p).endsWith("/api/tun/enable") && (i as RequestInit)?.method === "POST")).toBe(true);
  });

  it("disable posts /api/tun/disable", async () => {
    const fetchMock = vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
      if (String(input).endsWith("/api/tun/disable") && init?.method === "POST") return Promise.resolve(jsonResponse(200, DISABLED));
      return Promise.resolve(jsonResponse(404, {}));
    });
    vi.stubGlobal("fetch", fetchMock);
    const status = await useTunStore.getState().disable();
    expect(status.state).toBe("disabled");
    expect(useTunStore.getState().status?.state).toBe("disabled");
  });

  it("saveMihomoPath sends PUT /api/tun/settings with snake_case body", async () => {
    let seenBody: unknown = null;
    const fetchMock = vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
      if (String(input).endsWith("/api/tun/settings") && init?.method === "PUT") {
        seenBody = JSON.parse(String(init.body));
        return Promise.resolve(jsonResponse(200, { ...DISABLED, mihomo_configured_path: "C:/bin/mihomo.exe" }));
      }
      return Promise.resolve(jsonResponse(404, {}));
    });
    vi.stubGlobal("fetch", fetchMock);
    const status = await useTunStore.getState().saveMihomoPath("C:/bin/mihomo.exe");
    expect(seenBody).toEqual({ mihomo_path: "C:/bin/mihomo.exe" });
    expect(status.mihomo_configured_path).toBe("C:/bin/mihomo.exe");
  });

  it("surfaces ApiError code and message", async () => {
    const fetchMock = vi.fn(() =>
      Promise.resolve(jsonResponse(409, { error: "请先关闭 TUN", code: "tun_active_requires_proxy" })),
    );
    vi.stubGlobal("fetch", fetchMock);
    await expect(useTunStore.getState().enable()).rejects.toThrow("请先关闭 TUN");
    const state = useTunStore.getState();
    expect(state.errorCode).toBe("tun_active_requires_proxy");
    expect(state.error).toBe("请先关闭 TUN");
    expect(state.busy).toBe(false);
  });
});
