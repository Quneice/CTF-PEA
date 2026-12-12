import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { setApiBase, setApiToken } from "../../lib/api";
import { useAsset360Store } from "../useAsset360Store";

function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}

const fetchMock = vi.fn<typeof fetch>();

beforeEach(() => {
  setApiBase("http://127.0.0.1:18787");
  setApiToken("jwt-1");
  vi.stubGlobal("fetch", fetchMock);
  fetchMock.mockReset();
  useAsset360Store.getState().reset();
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("useAsset360Store", () => {
  it("loads the 360 aggregate and maps it", async () => {
    fetchMock.mockResolvedValue(
      jsonResponse(200, {
        asset: { id: 9, type: "ip", ip: "10.0.0.9", online_status: "online" },
        status: { asset_id: 9, online_status: "online", activity_level: "high", activity_score: 80 },
        categories: [{ id: 2, code: "oa", name: "OA", enabled: 1 }],
        dns: [],
        tls: [],
        access_paths: [{ id: 5, task_id: 1, name: "vpn", path_type: "vpn", status: "available" }],
        privileges: [],
        footholds: [],
        intel: [],
        attack_steps: [],
        relations: [],
      }),
    );

    await useAsset360Store.getState().load(9);
    const s = useAsset360Store.getState();
    expect(s.loading).toBe(false);
    expect(s.error).toBeNull();
    expect(s.data?.asset.id).toBe(9);
    expect(s.data?.asset.ip).toBe("10.0.0.9");
    expect(s.data?.status?.onlineStatus).toBe("online");
    expect(s.data?.categories[0]?.name).toBe("OA");
    expect(s.data?.accessPaths[0]?.name).toBe("vpn");
    expect(String(fetchMock.mock.calls[0]?.[0])).toContain("/api/assets/9/360");
  });

  it("captures load errors", async () => {
    fetchMock.mockResolvedValue(jsonResponse(404, { error: "资产不存在" }));
    await useAsset360Store.getState().load(9);
    const s = useAsset360Store.getState();
    expect(s.loading).toBe(false);
    expect(s.error).toBe("资产不存在");
  });
});
