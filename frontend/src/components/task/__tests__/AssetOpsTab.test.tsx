// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import AssetOpsTab from "../AssetOpsTab";
import { useAccessPathsStore } from "@/stores/useAccessPathsStore";
import { useAssetOpsStore } from "@/stores/useAssetOpsStore";

const fetchMock = vi.fn<typeof fetch>();

function respond(body: unknown): Response {
  return new Response(JSON.stringify(body), { status: 200, headers: { "Content-Type": "application/json" } });
}

beforeEach(() => {
  vi.stubGlobal("fetch", fetchMock);
  fetchMock.mockReset();
  fetchMock.mockImplementation(async (input) => {
    const url = String(input);
    if (url.includes("/asset-context")) {
      return respond([
        {
          task_id: 1,
          asset_id: 9,
          asset_type: "ip",
          ip: "10.0.0.9",
          network_position: "internal",
          access_path_id: 5,
          engagement_state: "controlled",
          source_summary: "pivot entry",
        },
      ]);
    }
    if (url.includes("/access-paths")) {
      return respond([
        {
          id: 5,
          task_id: 1,
          name: "corp-vpn",
          path_type: "vpn",
          direction: "external_to_internal",
          target_asset_id: 9,
          status: "available",
          availability: "available",
          success_count: 1,
          failure_count: 0,
        },
      ]);
    }
    if (url.includes("/asset-privileges")) {
      return respond([
        { id: 6, task_id: 1, account: "opsuser", privilege_level: "admin", status: "active" },
      ]);
    }
    return respond([]);
  });
  useAccessPathsStore.getState().reset();
  useAssetOpsStore.getState().reset();
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("AssetOpsTab", () => {
  it("renders task asset context, paths and privileges", async () => {
    render(<AssetOpsTab taskId="1" />);
    expect(await screen.findByText("corp-vpn")).toBeTruthy();
    expect(screen.getByText("opsuser")).toBeTruthy();
    expect(screen.getByText("internal")).toBeTruthy();
    expect(screen.getByText("controlled")).toBeTruthy();
    expect(screen.getByText("#5")).toBeTruthy();
  });
});
