import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { setApiBase, setApiToken } from "../../lib/api";
import { filterFuzzResults, parseFuzzPositions, useFuzzStore } from "../useFuzzStore";

// 契约(server/fuzzer.go):
// - POST /api/fuzzer/attacks {template_raw, mode, concurrency, record_traffic, payloads} → {attack_id, total}
// - POST /api/fuzzer/attacks/{id}/stop → {ok:true}
// - GET /api/pentest-tools/dicts/{id} → {entries:[{path}]}
// - SSE /api/fuzzer/attacks/{id}/stream:事件 snapshot(全量)/result(增量数组)/done

function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}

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
    if (this.closed) return;
    for (const fn of this.listeners.get(name) ?? []) fn({ data: JSON.stringify(data) });
  }
  close() {
    this.closed = true;
    this.closeSpy();
  }
}

const fetchMock = vi.fn<typeof fetch>();

const RESULT = {
  index: 0,
  combo: { u: "a" },
  status: 200,
  resp_len: 12,
  elapsed_ms: 34,
  body: "resp",
};

beforeEach(() => {
  vi.stubGlobal("fetch", fetchMock);
  vi.stubGlobal("EventSource", FakeEventSource);
  FakeEventSource.instances = [];
  fetchMock.mockReset();
  setApiBase("http://test.local");
  setApiToken(null);
  useFuzzStore.getState().reset();
});

afterEach(() => {
  vi.unstubAllGlobals();
  useFuzzStore.getState().reset();
});

describe("parseFuzzPositions", () => {
  it("按出现序去重", () => {
    expect(parseFuzzPositions("{{a}} {{b}} {{a}}")).toEqual(["a", "b"]);
  });
  it("无占位符返回空", () => {
    expect(parseFuzzPositions("hello world")).toEqual([]);
  });
});

describe("filterFuzzResults", () => {
  const rows = [
    { ...RESULT, index: 0, status: 200, resp_len: 100, combo: { u: "admin" } },
    { ...RESULT, index: 1, status: 404, resp_len: 20, combo: { u: "login" } },
    { ...RESULT, index: 2, status: 500, resp_len: 5000, combo: { u: "api" } },
  ];
  it("状态码过滤", () => {
    expect(filterFuzzResults(rows, { status: "404", minLen: "", maxLen: "", contains: "" })).toHaveLength(1);
    expect(filterFuzzResults(rows, { status: "4", minLen: "", maxLen: "", contains: "" })).toHaveLength(1);
  });
  it("长度区间过滤", () => {
    expect(filterFuzzResults(rows, { status: "", minLen: "50", maxLen: "", contains: "" })).toHaveLength(2);
    expect(filterFuzzResults(rows, { status: "", minLen: "", maxLen: "100", contains: "" })).toHaveLength(2);
  });
  it("payload 子串过滤", () => {
    expect(filterFuzzResults(rows, { status: "", minLen: "", maxLen: "", contains: "log" })).toHaveLength(1);
  });
});

describe("useFuzzStore", () => {
  it("start 提交攻击并连接 SSE", async () => {
    useFuzzStore.setState({
      templateText: "GET http://h/?u={{user}} HTTP/1.1\r\nHost: h\r\n\r\n",
      mode: "sniper",
      concurrency: 4,
      recordTraffic: true,
      payloadSources: { user: { kind: "raw", text: "a\nb" } },
    });
    fetchMock.mockImplementation(async (input, init) => {
      expect(String(input)).toBe("http://test.local/api/fuzzer/attacks");
      expect(init?.method).toBe("POST");
      const body = JSON.parse(String(init?.body));
      expect(body).toEqual({
        template_raw: "GET http://h/?u={{user}} HTTP/1.1\r\nHost: h\r\n\r\n",
        mode: "sniper",
        concurrency: 4,
        record_traffic: true,
        payloads: { user: ["a", "b"] },
      });
      return jsonResponse(200, { attack_id: "fz1", total: 2 });
    });
    const ok = await useFuzzStore.getState().start();
    expect(ok).toBe(true);
    const s = useFuzzStore.getState();
    expect(s.attackId).toBe("fz1");
    expect(s.total).toBe(2);
    expect(FakeEventSource.instances).toHaveLength(1);
    expect(FakeEventSource.instances[0].url).toBe("http://test.local/api/fuzzer/attacks/fz1/stream?token=");
  });

  it("SSE snapshot 替换、result 追加、done 收尾;refcount 归零才关闭", async () => {
    useFuzzStore.setState({ attackId: "fz1" });
    const st = useFuzzStore.getState();
    st.acquire();
    const es = FakeEventSource.instances[0];
    es.emit("snapshot", [RESULT]);
    expect(useFuzzStore.getState().results).toHaveLength(1);
    es.emit("result", [{ ...RESULT, index: 1 }, { ...RESULT, index: 2 }]);
    expect(useFuzzStore.getState().results).toHaveLength(3);
    expect(useFuzzStore.getState().done).toBe(false);
    es.emit("done", { sent: 3 });
    expect(useFuzzStore.getState().done).toBe(true);

    st.acquire(); // 第二次不新建连接
    expect(FakeEventSource.instances).toHaveLength(1);
    st.release();
    expect(es.closeSpy).not.toHaveBeenCalled();
    st.release();
    expect(es.closeSpy).toHaveBeenCalledTimes(1);
    es.emit("result", []); // 关闭后不再写入
    expect(useFuzzStore.getState().results).toHaveLength(3);
  });

  it("stop 调停止端点", async () => {
    useFuzzStore.setState({ attackId: "fz9" });
    fetchMock.mockImplementation(async (input, init) => {
      expect(String(input)).toBe("http://test.local/api/fuzzer/attacks/fz9/stop");
      expect(init?.method).toBe("POST");
      return jsonResponse(200, { ok: true });
    });
    await useFuzzStore.getState().stop();
  });

  it("loadDictEntries 从字典服务解析 payload", async () => {
    fetchMock.mockImplementation(async (input) => {
      expect(String(input)).toBe("http://test.local/api/pentest-tools/dicts/paths-small");
      return jsonResponse(200, { id: "paths-small", entries: [{ path: "/admin" }, { path: "/login" }] });
    });
    await useFuzzStore.getState().loadDictEntries("user", "paths-small");
    expect(useFuzzStore.getState().resolvedPayloads.user).toEqual(["/admin", "/login"]);
  });

  it("importTemplate 接收重放器草稿", () => {
    useFuzzStore.getState().importTemplate("GET http://x/ HTTP/1.1\r\nHost: x\r\n\r\n");
    expect(useFuzzStore.getState().templateText).toContain("GET http://x/");
  });
});

describe("useFuzzStore 修复回归(终审)", () => {
  it("字典加载失败写入 error 而非静默", async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse(404, { error: "no dict" }));
    await useFuzzStore.getState().loadDictEntries("user", "bad-dict");
    expect(useFuzzStore.getState().error).toBeTruthy();
  });

  it("acquire 先拉会话详情恢复 results/done/dropped", async () => {
    useFuzzStore.setState({ attackId: "fz5" });
    fetchMock.mockImplementation(async (input) => {
      expect(String(input)).toBe("http://test.local/api/fuzzer/attacks/fz5");
      return jsonResponse(200, {
        done: true,
        dropped: 7,
        results: [{ ...RESULT, index: 0, combo: { u: "a" } }],
      });
    });
    useFuzzStore.getState().acquire();
    await vi.waitFor(() => {
      const s = useFuzzStore.getState();
      expect(s.results).toHaveLength(1);
      expect(s.done).toBe(true);
      expect(s.dropped).toBe(7);
    });
    expect(FakeEventSource.instances).toHaveLength(1);
  });
});
