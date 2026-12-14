// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import EgressIpChip from "../EgressIpChip";
import type { SystemSettings } from "@/lib/types";
import { useEgressIpStore } from "@/stores/useEgressIpStore";
import { useSystemSettingsStore } from "@/stores/useSystemSettingsStore";

const fetchMock = vi.fn<typeof fetch>();

function snapshot(overrides: Record<string, unknown> = {}) {
  return {
    ok: true,
    ip: "155.254.105.126",
    route: "global",
    routeLabel: "全局代理",
    via: "http",
    latencyMs: 320,
    checkedAt: "2026-12-11T17:00:00+08:00",
    error: "",
    ...overrides,
  };
}

afterEach(() => {
  cleanup();
});

beforeEach(() => {
  fetchMock.mockReset();
  fetchMock.mockResolvedValue(
    new Response(JSON.stringify({ ok: true, ip: "155.254.105.126", route: "global", route_label: "全局代理", via: "http", latency_ms: 320, checked_at: "", error: "" }), {
      status: 200,
      headers: { "Content-Type": "application/json" },
    }),
  );
  vi.stubGlobal("fetch", fetchMock);
  useSystemSettingsStore.setState({ settings: { showEgressIp: true } as SystemSettings, saving: false, error: null });
  useEgressIpStore.setState({ data: snapshot(), loading: false, error: null });
});

describe("EgressIpChip", () => {
  it("renders the current exit IP and route", async () => {
    render(<EgressIpChip />);
    expect((await screen.findByText("155.254.105.126")).textContent).toBe("155.254.105.126");
    expect(screen.getByText("全局代理").textContent).toBe("全局代理");
  });

  it("renders a red failure state", async () => {
    fetchMock.mockResolvedValue(
      new Response(JSON.stringify({ ok: false, route: "global", route_label: "全局代理", error: "连不上代理" }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      }),
    );
    useEgressIpStore.setState({
      data: snapshot({ ok: false, ip: "", error: "连不上代理" }),
      loading: false,
      error: null,
    });
    render(<EgressIpChip />);
    expect((await screen.findByText("探测失败")).textContent).toBe("探测失败");
  });


  it("代理失败时显示直连按钮并 POST /api/egress/direct", async () => {
    useEgressIpStore.setState({
      data: snapshot({ ok: false, ip: "", error: "proxy unavailable" }),
      loading: false,
      error: null,
    });
    const confirmSpy = vi.spyOn(window, "confirm").mockReturnValue(true);
    let directCalled = false;
    fetchMock.mockImplementation((input: RequestInfo | URL) => {
      if (String(input) === "/api/egress/direct") {
        directCalled = true;
        return Promise.resolve(new Response(JSON.stringify({ ok: true, direct: true }), { status: 200, headers: { "Content-Type": "application/json" } }));
      }
      const body = directCalled
        ? { ok: true, ip: "1.2.3.4", route: "direct", route_label: "直连" }
        : { ok: false, route: "global", route_label: "全局代理", error: "proxy unavailable" };
      return Promise.resolve(new Response(JSON.stringify(body), { status: 200, headers: { "Content-Type": "application/json" } }));
    });
    render(<EgressIpChip />);
    fireEvent.click(await screen.findByRole("button", { name: "切到直连" }));
    await waitFor(() => {
      expect(fetchMock.mock.calls.some(([u, init]) => String(u) === "/api/egress/direct" && init?.method === "POST")).toBe(true);
    });
    expect(confirmSpy).toHaveBeenCalled();
    confirmSpy.mockRestore();
  });

  it("hides when show_egress_ip is off", () => {
    useSystemSettingsStore.setState({ settings: { showEgressIp: false } as SystemSettings });
    const { container } = render(<EgressIpChip />);
    expect(container.firstChild).toBeNull();
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
