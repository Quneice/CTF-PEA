// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import AccessPathsPage from "../AccessPathsPage";
import { useAccessPathsStore } from "@/stores/useAccessPathsStore";

const fetchMock = vi.fn<typeof fetch>();

function respond(body: unknown): Response {
  return new Response(JSON.stringify(body), { status: 200, headers: { "Content-Type": "application/json" } });
}

beforeEach(() => {
  vi.stubGlobal("fetch", fetchMock);
  fetchMock.mockReset();
  fetchMock.mockResolvedValue(
    respond([
      {
        id: 5,
        task_id: 1,
        name: "corp-vpn",
        path_type: "vpn",
        direction: "external_to_internal",
        entry_asset_id: 1,
        target_asset_id: 2,
        status: "available",
        availability: "available",
        success_count: 2,
        failure_count: 0,
      },
    ]),
  );
  useAccessPathsStore.getState().reset();
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("AccessPathsPage", () => {
  it("lists paths and refetches on status filter", async () => {
    render(<AccessPathsPage />);
    expect(await screen.findByText("corp-vpn")).toBeTruthy();
    expect(screen.getByText("vpn")).toBeTruthy();
    expect(fetchMock).toHaveBeenCalled();

    fireEvent.change(screen.getByLabelText("状态筛选"), { target: { value: "available" } });
    await waitFor(() => {
      const urls = fetchMock.mock.calls.map((c) => String(c[0]));
      expect(urls.some((u) => u.includes("status=available"))).toBe(true);
    });
  });
});
