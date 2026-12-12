// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useAsset360Store } from "@/stores/useAsset360Store";
import type { Asset360 } from "@/lib/types";
import Asset360Drawer from "../Asset360Drawer";

const VIEW: Asset360 = {
  asset: {
    id: 9,
    kind: "ip",
    taskIds: [1],
    ip: "10.0.0.9",
    lastSeen: "2026-12-10 10:00",
    detailKind: "ip",
    onlineStatus: "online",
    activityLevel: "high",
    activityScore: 80,
    networkPosition: "internal",
    privilegeCount: 1,
    footholdCount: 0,
    accessPathCount: 1,
  },
  details: { ip: { asset_id: 9, ip: "10.0.0.9", version: 4 } },
  status: {
    assetId: 9,
    onlineStatus: "online",
    activityLevel: "high",
    activityScore: 80,
    activityWindowDays: 30,
    responseTimeMs: 5,
    consecutiveFailures: 0,
  },
  categories: [{ id: 2, code: "oa", name: "OA", categoryType: "business_system", sortOrder: 0, enabled: true }],
  dns: [{ id: 3, assetId: 9, recordType: "PTR", value: "host.example", priority: 0, ttl: 0, isCurrent: true }],
  tls: [{ id: 4, sha256: "abc", subject: "CN=host", issuer: "CN=CA" }],
  accessPaths: [
    {
      id: 5,
      taskId: 1,
      name: "vpn",
      pathType: "vpn",
      direction: "external_to_internal",
      entryZoneId: 0,
      targetZoneId: 0,
      sourceNetworkPosition: "external",
      targetNetworkPosition: "internal",
      status: "available",
      availability: "available",
      successCount: 2,
      failureCount: 0,
    },
  ],
  privileges: [
    {
      id: 6,
      taskId: 1,
      targetScope: "host",
      account: "root",
      privilegeLevel: "root",
      status: "active",
    },
  ],
  footholds: [],
  intel: [],
  attackSteps: [],
  relations: [],
};

beforeEach(() => {
  useAsset360Store.setState({ assetId: 9, data: VIEW, loading: false, error: null });
  vi.stubGlobal(
    "fetch",
    vi.fn(async () =>
      new Response(
        JSON.stringify([
          {
            id: 7,
            credential_type: "password",
            account: "root",
            domain: "10.0.0.9",
            secret_value: "toor",
            storage_mode: "plaintext",
            status: "valid",
          },
        ]),
        { status: 200, headers: { "Content-Type": "application/json" } },
      ),
    ),
  );
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  useAsset360Store.getState().reset();
});

describe("Asset360Drawer", () => {
  it("renders tabs, status badge, path and plaintext credential copy", async () => {
    render(<Asset360Drawer assetId={9} open onClose={() => {}} />);
    expect(screen.getByText("资产 360 · 10.0.0.9")).toBeTruthy();
    expect(screen.getByText("在线")).toBeTruthy();
    expect(screen.getByText("OA")).toBeTruthy();

    fireEvent.click(screen.getByRole("tab", { name: "路径" }));
    expect(screen.getAllByText("vpn").length).toBeGreaterThan(0);
    expect(screen.getAllByText("available").length).toBeGreaterThan(0);

    fireEvent.click(screen.getByRole("tab", { name: "凭据权限据点" }));
    expect(await screen.findByText("toor")).toBeTruthy();
    expect(screen.getByLabelText("复制明文密钥")).toBeTruthy();
  });
});
