// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { setApiBase, setApiToken } from "../../lib/api";
import { useReconStore } from "../useReconStore";

// server 契约(server/recon_api.go,已核实):
// - GET  /api/recon/targets            → {targets:[{target,root_domain?,tools,last_seen}]}
// - GET  /api/recon/records?target=&tool_id=&limit= → {records:[ReconRecord]}
// - DELETE /api/recon/records/{job_id} → {deleted:true}
function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}

const BASE = "http://127.0.0.1:18787";
const fetchMock = vi.fn<typeof fetch>();

const targetRow = { target: "http://a.example.com", root_domain: "example.com", tools: 2, last_seen: "2026-12-02T10:00:00Z" };
const recordRow = {
  id: 1,
  job_id: "j1",
  tool_id: "pentest.scan.dir-enum",
  target: "http://a.example.com",
  root_domain: "example.com",
  params: { target_url: "http://a.example.com/" },
  summary: { rows: [{ path: "admin", status: 200 }], total: 1 },
  stdout_tail: "",
  job_created_at: "2026-12-02T10:00:00Z",
  ingested_at: "2026-12-02T10:01:00Z",
};

function calls(): string[] {
  return fetchMock.mock.calls.map((c) => String(c[0]));
}

beforeEach(() => {
  setApiBase(BASE);
  setApiToken("jwt-1");
  vi.stubGlobal("fetch", fetchMock);
  fetchMock.mockReset();
  useReconStore.getState().reset();
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("useReconStore(侦察情报库)", () => {
  it("loadTargets:GET /api/recon/targets → targets", async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse(200, { targets: [targetRow] }));
    await useReconStore.getState().loadTargets();
    expect(calls()[0]).toBe(`${BASE}/api/recon/targets`);
    expect(useReconStore.getState().targets).toHaveLength(1);
    expect(useReconStore.getState().targets[0].tools).toBe(2);
  });

  it("loadRecords:按 target 过滤请求 → records", async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse(200, { records: [recordRow] }));
    await useReconStore.getState().loadRecords("http://a.example.com");
    expect(calls()[0]).toBe(`${BASE}/api/recon/records?target=${encodeURIComponent("http://a.example.com")}`);
    expect(useReconStore.getState().records).toHaveLength(1);
    expect(useReconStore.getState().records[0].summary.total).toBe(1);
  });

  it("remove:DELETE 记录后刷新目标列表与当前记录列表", async () => {
    fetchMock.mockImplementation((input: RequestInfo | URL) => {
      const url = String(input);
      if (url === `${BASE}/api/recon/records/j1` && fetchMock.mock.calls.length === 1) {
        return Promise.resolve(jsonResponse(200, { deleted: true }));
      }
      if (url === `${BASE}/api/recon/targets`) return Promise.resolve(jsonResponse(200, { targets: [] }));
      if (url.startsWith(`${BASE}/api/recon/records`)) return Promise.resolve(jsonResponse(200, { records: [] }));
      return Promise.reject(new TypeError("unexpected " + url));
    });
    // 先建立当前过滤目标（remove 应按它刷新 records）。
    await useReconStore.getState().loadRecords("http://a.example.com");
    fetchMock.mockClear();
    fetchMock.mockImplementation((input: RequestInfo | URL) => {
      const url = String(input);
      if (url === `${BASE}/api/recon/records/j1`) return Promise.resolve(jsonResponse(200, { deleted: true }));
      if (url === `${BASE}/api/recon/targets`) return Promise.resolve(jsonResponse(200, { targets: [] }));
      if (url.startsWith(`${BASE}/api/recon/records`)) return Promise.resolve(jsonResponse(200, { records: [] }));
      return Promise.reject(new TypeError("unexpected " + url));
    });
    await useReconStore.getState().remove("j1");
    expect(calls().some((u) => u === `${BASE}/api/recon/records/j1`)).toBe(true);
    expect(calls().some((u) => u === `${BASE}/api/recon/targets`)).toBe(true);
    expect(
      calls().some((u) => u === `${BASE}/api/recon/records?target=${encodeURIComponent("http://a.example.com")}`),
    ).toBe(true);
  });
});
