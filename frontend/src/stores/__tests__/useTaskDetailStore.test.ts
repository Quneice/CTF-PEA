import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useTaskDetailStore } from "../useTaskDetailStore";

// 任务详情 store:findings 行需保留 finding_id / inherited(处置状态编辑的句柄与只读依据),
// 且提供 updateFindingStatus 就地更新(PATCH 成功后无需重新拉接口)。

const fetchMock = vi.fn<typeof fetch>();

function jsonResponse(body: unknown): Response {
  return new Response(JSON.stringify(body), { status: 200, headers: { "Content-Type": "application/json" } });
}

beforeEach(() => {
  vi.stubGlobal("fetch", fetchMock);
  fetchMock.mockReset();
  useTaskDetailStore.getState().close();
});

afterEach(() => {
  vi.unstubAllGlobals();
  useTaskDetailStore.getState().close();
});

describe("useTaskDetailStore findings 数据层", () => {
  it("open 加载的 findings 行保留 findingId 与 inherited", async () => {
    fetchMock.mockImplementation((input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("/api/tasks/7")) {
        return Promise.resolve(jsonResponse({ id: "7", name: "t", status: "done", tokens: {} }));
      }
      if (url.includes("/api/exploration/main-sessions")) {
        return Promise.resolve(jsonResponse({ sessions: [], current: 0 }));
      }
      if (url.includes("/api/exploration/findings")) {
        return Promise.resolve(jsonResponse([
          {
            id: "n1", finding_id: "11", name: "注入", severity: "high", status: "pending", vulnclass: "sqli", summary: "s", ts: "",
            assets: [{ id: 6128, type: "service", label: "https://we-cheers.top", ip: "8.145.57.62", port: 443 }],
          },
          { id: "n2", name: "节点态", severity: "low", status: "pending", vulnclass: "x", summary: "s", ts: "" },
          { id: "n3", finding_id: "13", inherited: true, name: "继承项", severity: "low", status: "pending", vulnclass: "x", summary: "s", ts: "" },
        ]));
      }
      return Promise.reject(new Error(`unexpected ${url}`));
    });

    await useTaskDetailStore.getState().open("7");
    const findings = useTaskDetailStore.getState().findings;
    expect(findings).toHaveLength(3);
    expect(findings[0].findingId).toBe("11");
    expect(findings[0].inherited).toBe(false);
    expect(findings[1].findingId).toBe("");
    expect(findings[2].inherited).toBe(true);
    expect(findings[0].assets).toEqual([
      { id: "6128", type: "service", label: "https://we-cheers.top", ip: "8.145.57.62", port: 443 },
    ]);
  });

  it("updateFindingStatus 就地更新对应行,其余行不变", () => {
    useTaskDetailStore.setState({
      findings: [
        { id: "n1", findingId: "11", vulnclass: "", name: "a", severity: "high", status: "pending", summary: "", ts: "", inherited: false },
        { id: "n2", findingId: "12", vulnclass: "", name: "b", severity: "low", status: "pending", summary: "", ts: "", inherited: false },
      ],
    });
    useTaskDetailStore.getState().updateFindingStatus("n1", "confirmed");
    const findings = useTaskDetailStore.getState().findings;
    expect(findings[0].status).toBe("confirmed");
    expect(findings[1].status).toBe("pending");
  });
});
