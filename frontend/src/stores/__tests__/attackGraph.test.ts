import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { setApiBase, setApiToken } from "@/lib/api";
import { useAttackGraphStore } from "../useAttackGraphStore";

const fetchMock = vi.fn<typeof fetch>();

function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}

beforeEach(() => {
  vi.stubGlobal("fetch", fetchMock);
  fetchMock.mockReset();
  setApiBase("http://test.local");
  setApiToken("jwt-test");
  useAttackGraphStore.getState().clear();
});

afterEach(() => {
  vi.unstubAllGlobals();
  useAttackGraphStore.getState().clear();
});

describe("useAttackGraphStore", () => {
  it("加载并映射攻击路径节点/边", async () => {
    fetchMock.mockResolvedValue(
      jsonResponse(200, {
        nodes: [
          {
            id: "asset:10",
            kind: "asset",
            label: "192.168.33.128:13000",
            sublabel: "Grafana · external",
            asset_id: 10,
            ip: "192.168.33.128",
            port: 13000,
            finding_count: 2,
            access_kind: "ssh",
            access_privilege: "user",
          },
          { id: "finding:101", kind: "finding", label: "Grafana CVE", severity: "critical" },
        ],
        edges: [
          { src: "asset:10", dst: "finding:101", rel: "has_finding" },
          { src: "external", dst: "asset:10", rel: "entry" },
          { src: "segment:9", dst: "asset:10", rel: "contains" },
        ],
      }),
    );

    await useAttackGraphStore.getState().load("6");
    const state = useAttackGraphStore.getState();
    expect(fetchMock).toHaveBeenCalledWith(
      "http://test.local/api/tasks/6/attack-graph",
      expect.objectContaining({ headers: expect.objectContaining({ Authorization: "Bearer jwt-test" }) }),
    );
    expect(state.nodes).toHaveLength(2);
    expect(state.nodes[0]).toMatchObject({
      id: "asset:10",
      kind: "asset",
      assetId: 10,
      port: 13000,
      findingCount: 2,
      accessKind: "ssh",
      accessPrivilege: "user",
    });
    expect(state.edges).toEqual([
      { src: "asset:10", dst: "finding:101", rel: "has_finding" },
      { src: "external", dst: "asset:10", rel: "entry" },
      { src: "segment:9", dst: "asset:10", rel: "contains" },
    ]);
    expect(state.loading).toBe(false);
    expect(state.error).toBeNull();
  });

  it("接口失败时保留错误", async () => {
    fetchMock.mockResolvedValue(jsonResponse(500, { error: "boom" }));
    await useAttackGraphStore.getState().load("6");
    expect(useAttackGraphStore.getState().error).toContain("boom");
  });
});
