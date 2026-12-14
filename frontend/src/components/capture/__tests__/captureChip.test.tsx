// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import CaptureChip from "../CaptureChip";
import type { SystemSettings } from "@/lib/types";
import { useSystemSettingsStore } from "@/stores/useSystemSettingsStore";
import { useToastStore } from "@/stores/useToastStore";

const fetchMock = vi.fn<typeof fetch>();

function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}

function settings(overrides: Partial<SystemSettings>): SystemSettings {
  return { trafficCapture: true, showEgressIp: true, ...overrides } as SystemSettings;
}

afterEach(() => {
  cleanup();
});

beforeEach(() => {
  fetchMock.mockReset();
  vi.stubGlobal("fetch", fetchMock);
  useSystemSettingsStore.setState({ settings: settings({ trafficCapture: true }), saving: false, error: null });
  useToastStore.setState({ toasts: [] });
});

describe("CaptureChip", () => {
  it("shows the on state", () => {
    render(<CaptureChip />);
    expect(screen.getByText("抓包 开")).toBeTruthy();
    expect(screen.getByRole("button", { name: /关闭流量捕获/ })).toBeTruthy();
  });

  it("shows the off state", () => {
    useSystemSettingsStore.setState({ settings: settings({ trafficCapture: false }) });
    render(<CaptureChip />);
    expect(screen.getByText("抓包 关")).toBeTruthy();
    expect(screen.getByRole("button", { name: /开启流量捕获/ })).toBeTruthy();
  });

  it("toggles capture off and persists the setting", async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse(200, { traffic_capture: false }));
    render(<CaptureChip />);

    fireEvent.click(screen.getByRole("button", { name: /关闭流量捕获/ }));

    await waitFor(() => expect(useSystemSettingsStore.getState().settings?.trafficCapture).toBe(false));
    const [url, init] = fetchMock.mock.calls[0];
    expect(String(url)).toContain("/api/settings");
    expect(init?.method).toBe("PUT");
    expect(JSON.parse(String(init?.body))).toEqual({ traffic_capture: false });
    expect(useToastStore.getState().toasts.some((t) => t.kind === "success" && t.message.includes("已关闭流量捕获"))).toBe(true);
  });

  it("keeps the on state and shows an error when saving fails", async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse(500, { error: "保存失败" }));
    render(<CaptureChip />);

    fireEvent.click(screen.getByRole("button", { name: /关闭流量捕获/ }));

    await waitFor(() => expect(useToastStore.getState().toasts.some((t) => t.kind === "error")).toBe(true));
    expect(useSystemSettingsStore.getState().settings?.trafficCapture).toBe(true);
    expect(screen.getByText("抓包 开")).toBeTruthy();
  });

  it("renders nothing before settings are loaded", () => {
    useSystemSettingsStore.setState({ settings: null });
    const { container } = render(<CaptureChip />);
    expect(container.firstChild).toBeNull();
  });
});
