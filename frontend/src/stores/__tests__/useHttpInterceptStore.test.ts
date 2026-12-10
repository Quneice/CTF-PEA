import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { setApiBase, setApiToken } from "../../lib/api";
import { decodePendingRaw, useHttpInterceptStore, type InterceptStateDto, type PendingEntryDto } from "../useHttpInterceptStore";

// server 契约(server/traffic_intercept.go,已 grep 核实):
// - GET /api/traffic/intercept → InterceptState{enabled,rules,timeout_seconds,max_pending,pending_count}
// - PUT /api/traffic/intercept body {enabled,rules,timeout_seconds} → 同上
// - GET /api/traffic/intercept/pending → PendingEntry[] {id,direction,method,url,status_code,raw(base64),created_at,deadline}
// - POST /api/traffic/intercept/pending/{id}/decide body {action,raw} → {ok:true};未知 id 404
// - GET /api/traffic/intercept/pending/stream → SSE,事件名恒为 pending,data 为全量快照

function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}

const STATE: InterceptStateDto = {
  enabled: false,
  rules: [{ host: "example", path: "" }],
  timeout_seconds: 60,
  max_pending: 200,
  pending_count: 1,
};

const ENTRY: PendingEntryDto = {
  id: "p1",
  direction: "request",
  method: "GET",
  url: "http://example.com/",
  status_code: 0,
  raw: "R0VUIEh0dHAvMS4x",
  created_at: "2026-12-01T00:00:00Z",
  deadline: "2026-12-01T00:01:00Z",
};

/** openSSE 底层是 new EventSource;用 fake 类捕获实例与事件分发。 */
class FakeEventSource {
  static instances: FakeEventSource[] = [];
  url: string;
  closeSpy = vi.fn();
  closed = false;
  private listeners = new Map<string, ((ev: { data: string }) => void)[]>();

  constructor(url: string) {
    this.url = url;
    FakeEventSource.instances.push(this);
  }

  addEventListener(name: string, fn: (ev: { data: string }) => void) {
    const list = this.listeners.get(name) ?? [];
    list.push(fn);
    this.listeners.set(name, list);
  }

  removeEventListener(name: string, fn: (ev: { data: string }) => void) {
    this.listeners.set(name, (this.listeners.get(name) ?? []).filter((f) => f !== fn));
  }

  emit(name: string, data: unknown) {
    if (this.closed) return; // 真实 EventSource close() 后不再派发
    for (const fn of this.listeners.get(name) ?? []) fn({ data: JSON.stringify(data) });
  }

  close() {
    this.closed = true;
    this.closeSpy();
  }
}

function calls(): string[] {
  return (fetchMock.mock.calls as unknown as [RequestInfo][]).map((c) => String(c[0]));
}

const fetchMock = vi.fn<typeof fetch>();

function seedPending(ids: string[]) {
  useHttpInterceptStore.setState({
    pending: ids.map((id) => ({ ...ENTRY, id })),
  });
}

beforeEach(() => {
  vi.stubGlobal("fetch", fetchMock);
  vi.stubGlobal("EventSource", FakeEventSource);
  FakeEventSource.instances = [];
  fetchMock.mockReset();
  setApiBase("http://test.local");
  setApiToken(null);
  useHttpInterceptStore.getState().reset();
});

afterEach(() => {
  vi.unstubAllGlobals();
  useHttpInterceptStore.getState().reset();
});

describe("useHttpInterceptStore", () => {
  it("load 拉取状态与挂起队列", async () => {
    fetchMock.mockImplementation(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith("/api/traffic/intercept")) return jsonResponse(200, STATE);
      if (url.endsWith("/api/traffic/intercept/pending")) return jsonResponse(200, [ENTRY]);
      return jsonResponse(404, { error: "unexpected " + url });
    });
    await useHttpInterceptStore.getState().load();
    const s = useHttpInterceptStore.getState();
    expect(s.state).toEqual(STATE);
    expect(s.pending).toHaveLength(1);
    expect(s.pending[0].id).toBe("p1");
    expect(calls()).toContain("http://test.local/api/traffic/intercept");
  });

  it("toggle 翻转开关并回写状态", async () => {
    useHttpInterceptStore.setState({
      state: { ...STATE },
    });
    fetchMock.mockImplementation(async (input, init) => {
      expect(String(input)).toBe("http://test.local/api/traffic/intercept");
      expect(init?.method).toBe("PUT");
      expect(JSON.parse(String(init?.body))).toEqual({
        enabled: true,
        rules: STATE.rules,
        timeout_seconds: 60,
      });
      return jsonResponse(200, { ...STATE, enabled: true });
    });
    await useHttpInterceptStore.getState().toggle();
    expect(useHttpInterceptStore.getState().state?.enabled).toBe(true);
  });

  it("saveConfig 提交规则与超时", async () => {
    useHttpInterceptStore.setState({ state: { ...STATE, enabled: true } });
    const rules = [
      { host: "a.local", path: "/api" },
      { host: "", path: "/admin" },
    ];
    fetchMock.mockImplementation(async (_input, init) => {
      expect(JSON.parse(String(init?.body))).toEqual({ enabled: true, rules, timeout_seconds: 30 });
      return jsonResponse(200, { ...STATE, enabled: true, rules, timeout_seconds: 30 });
    });
    await useHttpInterceptStore.getState().saveConfig(rules, 30);
    const s = useHttpInterceptStore.getState();
    expect(s.state?.timeout_seconds).toBe(30);
    expect(s.state?.rules).toEqual(rules);
  });

  it("decide 成功后移出 pending 并清空草稿", async () => {
    seedPending(["p1", "p2"]);
    useHttpInterceptStore.setState({ drafts: { p1: "GET /edited HTTP/1.1\r\n\r\n" } });
    fetchMock.mockImplementation(async (input, init) => {
      expect(String(input)).toBe("http://test.local/api/traffic/intercept/pending/p1/decide");
      expect(init?.method).toBe("POST");
      expect(JSON.parse(String(init?.body))).toEqual({ action: "forward_modified", raw: "GET /edited HTTP/1.1\r\n\r\n" });
      return jsonResponse(200, { ok: true });
    });
    const ok = await useHttpInterceptStore.getState().decide("p1", "forward_modified");
    expect(ok).toBe(true);
    const s = useHttpInterceptStore.getState();
    expect(s.pending.map((e) => e.id)).toEqual(["p2"]);
    expect(s.drafts["p1"]).toBeUndefined();
  });

  it("decide 未知 id 返回 false 且不动队列", async () => {
    seedPending(["p1"]);
    fetchMock.mockResolvedValueOnce(jsonResponse(404, { error: "not found" }));
    const ok = await useHttpInterceptStore.getState().decide("missing", "forward");
    expect(ok).toBe(false);
    expect(useHttpInterceptStore.getState().pending).toHaveLength(1);
  });

  it("SSE pending 快照替换队列;refcount 归零才关闭连接", async () => {
    const st = useHttpInterceptStore.getState();
    st.acquire();
    expect(FakeEventSource.instances).toHaveLength(1);
    const es = FakeEventSource.instances[0];
    expect(es.url).toBe("http://test.local/api/traffic/intercept/pending/stream?token=");

    st.acquire(); // 第二次 acquire 不新建连接
    expect(FakeEventSource.instances).toHaveLength(1);

    es.emit("pending", [ENTRY, { ...ENTRY, id: "p2" }]);
    expect(useHttpInterceptStore.getState().pending.map((e) => e.id)).toEqual(["p1", "p2"]);

    es.emit("pending", [{ ...ENTRY, id: "p3" }]); // 出队也走全量快照
    expect(useHttpInterceptStore.getState().pending.map((e) => e.id)).toEqual(["p3"]);

    st.release();
    expect(es.closeSpy).not.toHaveBeenCalled();
    st.release();
    expect(es.closeSpy).toHaveBeenCalledTimes(1);

    es.emit("pending", []); // 关闭后事件不再写入
    expect(useHttpInterceptStore.getState().pending.map((e) => e.id)).toEqual(["p3"]);
  });

  it("decodePendingRaw 解 base64 为 UTF-8 文本,失败时返回原文", () => {
    expect(decodePendingRaw("SGVsbG8=")).toBe("Hello");
    const utf8 = btoa(String.fromCharCode(...new TextEncoder().encode("请求体")));
    expect(decodePendingRaw(utf8)).toBe("请求体");
    expect(decodePendingRaw("!!!not-base64!!!")).toBe("!!!not-base64!!!");
  });
});

describe("useHttpInterceptStore decide 草稿回退", () => {
  it("未编辑时 forward_modified 发送解码后的原始报文", async () => {
    useHttpInterceptStore.setState({
      pending: [{ ...ENTRY }], // raw base64 → "GET Http/1.1"
      drafts: {},
    });
    fetchMock.mockImplementation(async (_input, init) => {
      expect(JSON.parse(String(init?.body))).toEqual({
        action: "forward_modified",
        raw: "GET Http/1.1",
      });
      return jsonResponse(200, { ok: true });
    });
    const ok = await useHttpInterceptStore.getState().decide("p1", "forward_modified");
    expect(ok).toBe(true);
  });
});
