// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import TunCard from "../TunCard";
import { setApiBase, setApiToken } from "@/lib/api";
import { useTunStore } from "@/stores/useTunStore";

function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}

const BASE = "http://127.0.0.1:18787";

const ACTIVE = {
  supported: true,
  enabled: true,
  state: "active",
  mihomo_path: "C:/bin/mihomo.exe",
  mihomo_configured_path: "C:/bin/mihomo.exe",
  mihomo_version: "v1.19.14",
  wintun_ok: true,
  helper_pid: 66,
  mihomo_pid: 55,
  dns_addr: "127.0.0.1:1053",
  upstream_proxy: "http://***@1.2.3.4:8080",
  rules_summary: { exempt_proxy_endpoints: 3, exempt_local_proxy_procs: 1, exempt_llm_hosts: 2 },
};

const DISABLED = {
  supported: true,
  enabled: false,
  state: "disabled",
  mihomo_configured_path: "",
  wintun_ok: false,
  rules_summary: { exempt_proxy_endpoints: 0, exempt_local_proxy_procs: 0, exempt_llm_hosts: 0 },
};

describe("TunCard", () => {
  beforeEach(() => {
    setApiBase(BASE);
    setApiToken("t");
    useTunStore.getState().reset();
  });
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it("renders active status diagnostics and exemption counts", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn((input: RequestInfo | URL) => {
        if (String(input).endsWith("/api/tun/status")) return Promise.resolve(jsonResponse(200, ACTIVE));
        return Promise.resolve(jsonResponse(404, {}));
      }),
    );
    render(<TunCard />);
    await waitFor(() => expect(screen.getByText("active")).toBeDefined());
    expect(screen.getByText("v1.19.14")).toBeDefined();
    expect(screen.getByText("wintun.dll")).toBeDefined();
    expect(screen.getByText(/helper PID.*66/i)).toBeDefined();
    expect(screen.getByText(/mihomo PID.*55/i)).toBeDefined();
    expect(screen.getByText("127.0.0.1:1053")).toBeDefined();
    expect(screen.getByText("http://***@1.2.3.4:8080")).toBeDefined();
    expect(screen.getByText(/代理端点例外.*3/)).toBeDefined();
    expect(screen.getByText(/本地代理进程例外.*1/)).toBeDefined();
    expect(screen.getByText(/LLM 例外.*2/)).toBeDefined();
  });

  it("asks for confirmation before enabling", async () => {
    const fetchMock = vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
      if (String(input).endsWith("/api/tun/status")) return Promise.resolve(jsonResponse(200, DISABLED));
      if (String(input).endsWith("/api/tun/enable") && init?.method === "POST") return Promise.resolve(jsonResponse(200, ACTIVE));
      return Promise.resolve(jsonResponse(404, {}));
    });
    vi.stubGlobal("fetch", fetchMock);
    const confirmMock = vi.spyOn(window, "confirm");
    confirmMock.mockReturnValueOnce(false);
    render(<TunCard />);
    await waitFor(() => expect(screen.getByRole("switch")).toBeDefined());
    fireEvent.click(screen.getByRole("switch"));
    expect(confirmMock).toHaveBeenCalledTimes(1);
    expect(fetchMock.mock.calls.some(([p]) => String(p).endsWith("/api/tun/enable"))).toBe(false);

    confirmMock.mockReturnValueOnce(true);
    fireEvent.click(screen.getByRole("switch"));
    await waitFor(() => {
      expect(fetchMock.mock.calls.some(([p, i]) => String(p).endsWith("/api/tun/enable") && (i as RequestInit)?.method === "POST")).toBe(true);
    });
    expect(String(confirmMock.mock.calls[0][0])).toContain("TUN");
  });

  it("shows error state with error_code and disable button", async () => {
    const fetchMock = vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
      if (String(input).endsWith("/api/tun/status")) {
        return Promise.resolve(
          jsonResponse(200, {
            ...ACTIVE,
            state: "error",
            error_code: "mihomo_exited",
            error: "mihomo 异常退出",
            wintun_ok: true,
          }),
        );
      }
      if (String(input).endsWith("/api/tun/disable") && init?.method === "POST") return Promise.resolve(jsonResponse(200, DISABLED));
      return Promise.resolve(jsonResponse(404, {}));
    });
    vi.stubGlobal("fetch", fetchMock);
    render(<TunCard />);
    await waitFor(() => expect(screen.getByText("mihomo_exited")).toBeDefined());
    expect(screen.getByText("mihomo 异常退出")).toBeDefined();
    fireEvent.click(screen.getByRole("button", { name: /关闭 TUN/ }));
    await waitFor(() => {
      expect(fetchMock.mock.calls.some(([p, i]) => String(p).endsWith("/api/tun/disable") && (i as RequestInit)?.method === "POST")).toBe(true);
    });
  });

  it("disables switch and explains unsupported", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn((input: RequestInfo | URL) => {
        if (String(input).endsWith("/api/tun/status")) {
          return Promise.resolve(jsonResponse(200, { ...DISABLED, supported: false, state: "unsupported" }));
        }
        return Promise.resolve(jsonResponse(404, {}));
      }),
    );
    render(<TunCard />);
    await waitFor(() => expect((screen.getByRole("switch") as HTMLButtonElement).disabled).toBe(true));
    expect(screen.getByText(/仅支持 Windows/)).toBeDefined();
  });
});
