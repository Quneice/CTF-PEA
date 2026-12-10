import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useFindingTrafficStore } from "../useFindingTrafficStore";

// server 契约(server/finding_traffic.go):
// - GET  /api/exploration/findings/{id}/traffic            → FindingTraffic{finding_id,version,report_version,bindings[]}
// - GET  …/traffic/{binding_id}                            → {binding, request: preview, response: preview}
// - GET  …/traffic/{binding_id}/body?side=&offset=&length= → preview{content,offset,total,next_offset,truncated,binary}
// - POST …/traffic            body {traffic_refs:[{traffic_id,role,note}]}(server db.TrafficRef 字段为 traffic_id)
// - PATCH …/traffic/{binding_id} body {version, role?, note?}(乐观锁;409=db.ErrEvidenceConflict)
// - DELETE …/traffic/{binding_id} body {version}
// - PUT  …/traffic/order        body {binding_ids: string[], version}
function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}

/** server trafficSummary 形态(bindings 含 snapshot;列表接口已抹去 req_head/resp_head)。 */
function trafficPayload(version: number, bindings: unknown[]) {
  return { finding_id: "42", version, report_version: 2, bindings };
}

function rawBinding(id: string, overrides: Record<string, unknown> = {}) {
  return {
    id,
    finding_id: "42",
    snapshot_id: `snap-${id}`,
    role: "supporting",
    note: "",
    position: Number(id),
    created_at: "2026-11-22T08:00:00Z",
    snapshot: {
      id: `snap-${id}`,
      source_traffic_id: `t-${id}`,
      captured_at: 1763798400,
      url: `http://demo.test/a?id=${id}`,
      method: "GET",
      status: 200,
      content_type: "text/html",
      req_hash: "rh",
      resp_hash: "sh",
      req_len: 10,
      resp_len: 20,
    },
    ...overrides,
  };
}

const fetchMock = vi.fn<typeof fetch>();

beforeEach(() => {
  vi.stubGlobal("fetch", fetchMock);
  fetchMock.mockReset();
  useFindingTrafficStore.getState().reset();
});

afterEach(() => {
  vi.unstubAllGlobals();
});

function mockList(version = 3, bindings: unknown[] = [rawBinding("7"), rawBinding("9")]) {
  fetchMock.mockImplementation((input: RequestInfo | URL) => {
    const url = String(input);
    if (url === "/api/exploration/findings/42/traffic") {
      return Promise.resolve(jsonResponse(200, trafficPayload(version, bindings)));
    }
    return Promise.reject(new TypeError("unexpected " + url));
  });
}

describe("useFindingTrafficStore(证据流量绑定)", () => {
  it("load 拉取绑定清单并映射 camelCase(version/bindings/snapshot.sourceTrafficId)", async () => {
    mockList(3, [rawBinding("7", { role: "proof", note: "命中注入" })]);
    await useFindingTrafficStore.getState().load("42");
    const s = useFindingTrafficStore.getState();
    expect(s.findingId).toBe("42");
    expect(s.version).toBe(3);
    expect(s.reportVersion).toBe(2);
    expect(s.loading).toBe(false);
    expect(s.error).toBeNull();
    expect(s.bindings).toHaveLength(1);
    expect(s.bindings[0]).toMatchObject({
      id: "7",
      findingId: "42",
      snapshotId: "snap-7",
      role: "proof",
      note: "命中注入",
      position: 7,
    });
    expect(s.bindings[0].snapshot.sourceTrafficId).toBe("t-7");
    expect(s.bindings[0].snapshot.reqLen).toBe(10);
    expect(s.bindings[0].snapshot.respLen).toBe(20);
  });

  it("load 失败 → error,不写入 bindings", async () => {
    fetchMock.mockResolvedValue(jsonResponse(500, { error: "boom", code: "http_500" }));
    await useFindingTrafficStore.getState().load("42");
    const s = useFindingTrafficStore.getState();
    expect(s.error).toBe("boom");
    expect(s.bindings).toEqual([]);
  });

  it("bind POST body {traffic_refs:[{traffic_id,role,note}]},响应回填清单", async () => {
    mockList();
    await useFindingTrafficStore.getState().load("42");
    fetchMock.mockImplementation((input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url === "/api/exploration/findings/42/traffic" && init?.method === "POST") {
        expect(JSON.parse(String(init.body))).toEqual({
          traffic_refs: [{ traffic_id: "t-11", role: "supporting", note: "" }],
        });
        return Promise.resolve(
          jsonResponse(200, trafficPayload(4, [rawBinding("7"), rawBinding("11", { role: "baseline" })])),
        );
      }
      return Promise.reject(new TypeError("unexpected " + url));
    });
    const ok = await useFindingTrafficStore
      .getState()
      .bind("42", [{ trafficId: "t-11", role: "supporting", note: "" }]);
    expect(ok).toBe(true);
    const s = useFindingTrafficStore.getState();
    expect(s.version).toBe(4);
    expect(s.bindings.map((b) => b.id)).toEqual(["7", "11"]);
    expect(s.mutating).toBe(false);
    expect(s.conflict).toBeNull();
  });

  it("update PATCH body 携带当前 version(乐观锁),响应回填新 version", async () => {
    mockList(3);
    await useFindingTrafficStore.getState().load("42");
    fetchMock.mockImplementation((input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url === "/api/exploration/findings/42/traffic/7" && init?.method === "PATCH") {
        expect(JSON.parse(String(init.body))).toEqual({ version: 3, role: "proof", note: "更新说明" });
        return Promise.resolve(jsonResponse(200, trafficPayload(5, [rawBinding("7", { role: "proof", note: "更新说明" })])));
      }
      return Promise.reject(new TypeError("unexpected " + url));
    });
    const ok = await useFindingTrafficStore.getState().update("42", "7", { role: "proof", note: "更新说明" });
    expect(ok).toBe(true);
    const s = useFindingTrafficStore.getState();
    expect(s.version).toBe(5);
    expect(s.bindings[0]).toMatchObject({ role: "proof", note: "更新说明" });
  });

  it("remove DELETE body 携带 version,移除对应绑定", async () => {
    mockList(3, [rawBinding("7"), rawBinding("9")]);
    await useFindingTrafficStore.getState().load("42");
    fetchMock.mockImplementation((input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url === "/api/exploration/findings/42/traffic/9" && init?.method === "DELETE") {
        expect(JSON.parse(String(init.body))).toEqual({ version: 3 });
        return Promise.resolve(jsonResponse(200, trafficPayload(6, [rawBinding("7")])));
      }
      return Promise.reject(new TypeError("unexpected " + url));
    });
    const ok = await useFindingTrafficStore.getState().remove("42", "9");
    expect(ok).toBe(true);
    expect(useFindingTrafficStore.getState().version).toBe(6);
    expect(useFindingTrafficStore.getState().bindings.map((b) => b.id)).toEqual(["7"]);
  });

  it("reorder PUT body {binding_ids,version}(binding_ids 保持字符串)", async () => {
    mockList(3);
    await useFindingTrafficStore.getState().load("42");
    fetchMock.mockImplementation((input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url === "/api/exploration/findings/42/traffic/order" && init?.method === "PUT") {
        expect(JSON.parse(String(init.body))).toEqual({ binding_ids: ["9", "7"], version: 3 });
        return Promise.resolve(jsonResponse(200, trafficPayload(7, [rawBinding("9"), rawBinding("7")])));
      }
      return Promise.reject(new TypeError("unexpected " + url));
    });
    const ok = await useFindingTrafficStore.getState().reorder("42", ["9", "7"]);
    expect(ok).toBe(true);
    expect(useFindingTrafficStore.getState().version).toBe(7);
    expect(useFindingTrafficStore.getState().bindings.map((b) => b.id)).toEqual(["9", "7"]);
  });

  it("409 冲突:conflict 文案含「冲突」且自动 load 刷新清单(乐观锁钉子)", async () => {
    mockList(3);
    await useFindingTrafficStore.getState().load("42");
    let listCalls = 0;
    fetchMock.mockImplementation((input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url === "/api/exploration/findings/42/traffic/7" && init?.method === "PATCH") {
        expect(JSON.parse(String(init.body))).toEqual({ version: 3, note: "过期编辑" });
        return Promise.resolve(jsonResponse(409, { error: "流量证据已变更，请刷新后重试", code: "http_409" }));
      }
      if (url === "/api/exploration/findings/42/traffic" && (init?.method ?? "GET") === "GET") {
        listCalls += 1;
        return Promise.resolve(jsonResponse(200, trafficPayload(9, [rawBinding("7", { note: "服务器最新说明" })])));
      }
      return Promise.reject(new TypeError("unexpected " + url));
    });
    const ok = await useFindingTrafficStore.getState().update("42", "7", { note: "过期编辑" });
    expect(ok).toBe(false);
    const s = useFindingTrafficStore.getState();
    expect(s.conflict).toContain("冲突");
    // 自动刷新:load 被重新调用,version/bindings 已被服务端最新值覆盖
    expect(listCalls).toBe(1);
    expect(s.version).toBe(9);
    expect(s.bindings[0].note).toBe("服务器最新说明");
    expect(s.mutating).toBe(false);
  });

  it("reorder 409 同样自动刷新(reorder 冲突分支)", async () => {
    mockList(3);
    await useFindingTrafficStore.getState().load("42");
    let listCalls = 0;
    fetchMock.mockImplementation((input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url === "/api/exploration/findings/42/traffic/order" && init?.method === "PUT") {
        return Promise.resolve(jsonResponse(409, { error: "流量证据已变更，请刷新后重试", code: "http_409" }));
      }
      if (url === "/api/exploration/findings/42/traffic") {
        listCalls += 1;
        return Promise.resolve(jsonResponse(200, trafficPayload(12, [rawBinding("7")])));
      }
      return Promise.reject(new TypeError("unexpected " + url));
    });
    const ok = await useFindingTrafficStore.getState().reorder("42", ["7"]);
    expect(ok).toBe(false);
    expect(useFindingTrafficStore.getState().conflict).toContain("冲突");
    expect(listCalls).toBe(1);
    expect(useFindingTrafficStore.getState().version).toBe(12);
  });

  it("非 409 失败:mutateError,不触发自动刷新", async () => {
    mockList(3);
    await useFindingTrafficStore.getState().load("42");
    let listCalls = 0;
    fetchMock.mockImplementation((input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url === "/api/exploration/findings/42/traffic/7" && init?.method === "PATCH") {
        return Promise.resolve(jsonResponse(422, { error: "无效的流量用途", code: "http_422" }));
      }
      if (url === "/api/exploration/findings/42/traffic") {
        listCalls += 1;
        return Promise.resolve(jsonResponse(200, trafficPayload(3, [])));
      }
      return Promise.reject(new TypeError("unexpected " + url));
    });
    const ok = await useFindingTrafficStore.getState().update("42", "7", { role: "proof" });
    expect(ok).toBe(false);
    const s = useFindingTrafficStore.getState();
    expect(s.mutateError).toBe("无效的流量用途");
    expect(s.conflict).toBeNull();
    expect(listCalls).toBe(0);
  });
});

describe("useFindingTrafficStore(详情与大报文分页)", () => {
  function mockDetail(firstContent = "first-half") {
    fetchMock.mockImplementation((input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url === "/api/exploration/findings/42/traffic/7") {
        return Promise.resolve(
          jsonResponse(200, {
            binding: rawBinding("7"),
            request: { content: firstContent, offset: 0, total: 100, next_offset: firstContent.length, truncated: true, binary: false },
            response: { content: "resp", offset: 0, total: 4, next_offset: 4, truncated: false, binary: false },
          }),
        );
      }
      if (url.startsWith("/api/exploration/findings/42/traffic/7/body")) {
        const side = new URL(url, "http://x").searchParams.get("side");
        const offset = Number(new URL(url, "http://x").searchParams.get("offset"));
        expect(side === "request" || side === "response").toBe(true);
        expect(init?.method ?? "GET").toBe("GET");
        return Promise.resolve(
          jsonResponse(200, {
            content: "+more",
            offset,
            total: 100,
            next_offset: offset + 6,
            truncated: offset + 6 < 100,
            binary: false,
          }),
        );
      }
      return Promise.reject(new TypeError("unexpected " + url));
    });
  }

  it("loadDetail 拉取详情并映射 preview(nextOffset/binary)", async () => {
    mockDetail();
    await useFindingTrafficStore.getState().loadDetail("42", "7");
    const s = useFindingTrafficStore.getState();
    expect(s.detailLoading).toBe(false);
    expect(s.detail?.binding.id).toBe("7");
    expect(s.detail?.request).toMatchObject({ content: "first-half", offset: 0, total: 100, nextOffset: 10, truncated: true });
    expect(s.detail?.response).toMatchObject({ truncated: false, binary: false });
  });

  it("loadMoreBody 用 next_offset 续拉并追加拼接 content(offset 递增)", async () => {
    mockDetail();
    const store = useFindingTrafficStore.getState();
    await store.loadDetail("42", "7");
    const bodyUrls: string[] = [];
    fetchMock.mockImplementation((input: RequestInfo | URL) => {
      const url = String(input);
      bodyUrls.push(url);
      const offset = Number(new URL(url, "http://x").searchParams.get("offset"));
      return Promise.resolve(
        jsonResponse(200, {
          content: "+more" + offset,
          offset,
          total: 100,
          next_offset: offset + 6,
          truncated: offset < 50,
          binary: false,
        }),
      );
    });
    await useFindingTrafficStore.getState().loadMoreBody("request");
    await useFindingTrafficStore.getState().loadMoreBody("request");
    const s = useFindingTrafficStore.getState();
    // offset 递增:10 → 16,内容追加拼接
    expect(bodyUrls).toEqual([
      "/api/exploration/findings/42/traffic/7/body?side=request&offset=10",
      "/api/exploration/findings/42/traffic/7/body?side=request&offset=16",
    ]);
    expect(s.detail?.request.content).toBe("first-half+more10+more16");
    expect(s.detail?.request.offset).toBe(16);
    expect(s.detail?.request.truncated).toBe(true);
  });

  it("truncated=false 时 loadMoreBody 不再请求;二进制正文不追加", async () => {
    mockDetail();
    await useFindingTrafficStore.getState().loadDetail("42", "7");
    // response 侧 truncated=false → 不发请求
    await useFindingTrafficStore.getState().loadMoreBody("response");
    // 详情仍在,未触发 body 请求
    expect(useFindingTrafficStore.getState().detail?.response.content).toBe("resp");

    // 二进制正文:不追加拼接
    fetchMock.mockImplementation((input: RequestInfo | URL) => {
      const url = String(input);
      if (url === "/api/exploration/findings/42/traffic/7") {
        return Promise.resolve(
          jsonResponse(200, {
            binding: rawBinding("7"),
            request: { content: "", offset: 0, total: 4096, next_offset: 0, truncated: true, binary: true },
            response: { content: "x", offset: 0, total: 1, next_offset: 1, truncated: false, binary: false },
          }),
        );
      }
      return Promise.resolve(
        jsonResponse(200, { content: "[二进制]", offset: 0, total: 4096, next_offset: 0, truncated: true, binary: true }),
      );
    });
    await useFindingTrafficStore.getState().loadDetail("42", "7");
    await useFindingTrafficStore.getState().loadMoreBody("request");
    const s = useFindingTrafficStore.getState();
    expect(s.detail?.request.binary).toBe(true);
    expect(s.detail?.request.content).toBe("");
  });

  it("loadDetail 失败 → detailError;切换 binding 重新加载", async () => {
    fetchMock.mockResolvedValue(jsonResponse(404, { error: "binding not found", code: "http_404" }));
    await useFindingTrafficStore.getState().loadDetail("42", "7");
    expect(useFindingTrafficStore.getState().detailError).toBe("binding not found");
    expect(useFindingTrafficStore.getState().detail).toBeNull();
  });
});
