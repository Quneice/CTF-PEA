import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { TrafficExchange } from "../../lib/types";
import {
  REPEATER_MAX_HISTORY,
  REPEATER_STORAGE_KEY,
  parseHeadersText,
  parseRawRequest,
  requestFromTraffic,
  useRepeaterStore,
} from "../useRepeaterStore";

// server 契约(server/repeater.go):
// - POST /api/repeater/send  body {method, http_version?, url, headers:{k:v}, body, timeout_ms?,
//   insecure_skip_verify?, use_recording_proxy?}
//   → {status, status_text, proto, headers:{k:[v]}, body, body_truncated, body_bytes, elapsed_ms, url, error?}
// 编辑器语义对照 up:web/src/components/repeater/repeater-http.ts(6997a46):
// 原文 textarea(首行 METHOD path HTTP/x.y + 头 + 空行 + 正文),发送时 parseRawRequest
// 拆成结构化 JSON;body 原文透传不改写;历史封顶 20;localStorage 手动持久化。

function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}

function sendPayload(overrides: Record<string, unknown> = {}) {
  return {
    status: 200,
    status_text: "200 OK",
    proto: "HTTP/1.1",
    headers: { "Content-Type": ["application/json"] },
    body: '{"ok":true}',
    body_truncated: false,
    body_bytes: 12,
    elapsed_ms: 42,
    url: "http://demo.test/api/login",
    ...overrides,
  };
}

function exchange(overrides: Partial<TrafficExchange> = {}): TrafficExchange {
  return {
    id: "t-1",
    ts: "2026-11-22T08:00:00Z",
    host: "demo.test",
    method: "POST",
    url: "http://demo.test/api/login",
    status: 200,
    contentType: "application/json",
    respLen: 12,
    ...overrides,
  };
}

const RAW_REQ =
  "POST /api/login HTTP/1.1\nHost: demo.test\nContent-Type: application/json\n\n{\"user\":\"admin\",\"pass\":\"x\"}";

const fetchMock = vi.fn<typeof fetch>();

// node 环境无 localStorage,沿 sortPreference.test.ts 约定 stub 一个内存实现
const storageMock = (() => {
  const map = new Map<string, string>();
  return {
    getItem: (k: string) => map.get(k) ?? null,
    setItem: (k: string, v: string) => void map.set(k, String(v)),
    removeItem: (k: string) => void map.delete(k),
    clear: () => map.clear(),
  };
})();

beforeEach(() => {
  vi.stubGlobal("fetch", fetchMock);
  vi.stubGlobal("localStorage", storageMock);
  storageMock.clear();
  fetchMock.mockReset();
  useRepeaterStore.getState().reset();
  fetchMock.mockImplementation(() => Promise.resolve(jsonResponse(200, sendPayload())));
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("纯函数(报文解析)", () => {
  it("parseHeadersText 逐行拆 k:v,同名头合并(cookie 分号/其余逗号)", () => {
    const h = parseHeadersText("Host: demo.test\nX-A: 1\nX-A: 2\nCookie: a=1\nCookie: b=2\nbad-line");
    expect(h).toEqual({ Host: "demo.test", "X-A": "1, 2", Cookie: "a=1; b=2" });
  });

  it("parseRawRequest 解析首行/头/正文,路径补 targetOrigin", () => {
    const p = parseRawRequest("POST /api/login HTTP/1.1\nHost: demo.test\n\nbody-here", "http://demo.test");
    expect(p.method).toBe("POST");
    expect(p.url).toBe("http://demo.test/api/login");
    expect(p.headersText).toBe("Host: demo.test");
    expect(p.body).toBe("body-here");
    expect(p.httpVersion).toBe("HTTP/1.1");
  });

  it("parseRawRequest 首行非法抛中文错误", () => {
    expect(() => parseRawRequest("not-a-request\n\nbody")).toThrow(/请求首行/);
  });

  it("requestFromTraffic 缺 Host 头时按 exchange.url 补齐", () => {
    const r = requestFromTraffic("GET /a HTTP/1.1\nX-A: 1\n\nbody", {
      method: "GET",
      url: "http://demo.test/a",
      host: "demo.test",
    });
    expect(r.targetOrigin).toBe("http://demo.test");
    expect(r.requestText).toContain("Host: demo.test");
    expect(r.requestText).toContain("X-A: 1");
    expect(r.requestText.endsWith("body")).toBe(true);
  });

  it("requestFromTraffic 拒绝不完整报文", () => {
    expect(() => requestFromTraffic("垃圾报文", { method: "GET", url: "http://x.test/", host: "x.test" })).toThrow(
      /请求报文不完整/,
    );
  });
});

describe("seedFromEvidence(发送到 Repeater)", () => {
  it("用原文填充请求编辑器并解析出 method/url/target", () => {
    const ok = useRepeaterStore.getState().seedFromEvidence(exchange(), RAW_REQ);
    expect(ok).toBe(true);
    const s = useRepeaterStore.getState();
    expect(s.requestText).toBe(RAW_REQ);
    expect(s.parsed).toMatchObject({ method: "POST", url: "http://demo.test/api/login", body: '{"user":"admin","pass":"x"}' });
    expect(s.targetOrigin).toBe("http://demo.test");
    // 新草稿:清掉上一次响应与错误
    expect(s.response).toBeNull();
    expect(s.error).toBeNull();
  });

  it("报文不完整时返回 false 并置错误文案", () => {
    const ok = useRepeaterStore.getState().seedFromEvidence(exchange(), "不是完整报文");
    expect(ok).toBe(false);
    expect(useRepeaterStore.getState().error).toContain("请求报文不完整");
    // 编辑器草稿不被半途报文污染
    expect(useRepeaterStore.getState().requestText).toBe("");
  });

  it("未 hydrate 时 seed 先恢复存档(已存历史/选项不被空内存态冲掉)", () => {
    localStorage.setItem(
      REPEATER_STORAGE_KEY,
      JSON.stringify({
        version: 1,
        requestText: "GET /old HTTP/1.1\nHost: old.test\n\n",
        targetOrigin: "http://old.test",
        useRecordingProxy: false,
        insecure: true,
        response: null,
        history: [
          {
            id: "h1",
            at: "2026-11-22T08:00:00Z",
            method: "GET",
            url: "http://old.test/",
            requestText: "GET /old HTTP/1.1\nHost: old.test\n\n",
            response: {
              status: 200,
              statusText: "200 OK",
              proto: "HTTP/1.1",
              headers: {},
              body: "",
              bodyTruncated: false,
              bodyBytes: 0,
              elapsedMs: 1,
              url: "http://old.test/",
            },
          },
        ],
      }),
    );
    // 模拟重启:内存清空,localStorage 保留;随后直接从流量页 seed(不经过工作台 hydrate)
    useRepeaterStore.getState().reset();
    expect(useRepeaterStore.getState().hydrated).toBe(false);
    const ok = useRepeaterStore.getState().seedFromEvidence(exchange(), RAW_REQ);
    expect(ok).toBe(true);
    const s = useRepeaterStore.getState();
    expect(s.hydrated).toBe(true);
    expect(s.requestText).toContain("POST /api/login"); // 新草稿
    expect(s.insecure).toBe(true); // 存档选项被恢复
    expect(s.useRecordingProxy).toBe(false);
    expect(s.history).toHaveLength(1); // 存档历史保留
    expect(JSON.parse(localStorage.getItem(REPEATER_STORAGE_KEY)!).history).toHaveLength(1); // 落盘同样未冲掉
  });
});

describe("send(POST /api/repeater/send)", () => {
  it("send 按原文拆结构化请求,body 字段透传原文", async () => {
    useRepeaterStore.getState().seedFromEvidence(exchange(), RAW_REQ);
    const ok = await useRepeaterStore.getState().send();
    expect(ok).toBe(true);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0];
    expect(String(url)).toBe("/api/repeater/send");
    expect(init?.method).toBe("POST");
    const sent = JSON.parse(String(init?.body));
    expect(sent).toMatchObject({
      method: "POST",
      http_version: "HTTP/1.1",
      url: "http://demo.test/api/login",
      body: '{"user":"admin","pass":"x"}',
      insecure_skip_verify: false,
      use_recording_proxy: true,
    });
    expect(sent.headers).toEqual({ Host: "demo.test", "Content-Type": "application/json" });
    // 响应映射为 camelCase 并进入视图状态 + 历史
    const s = useRepeaterStore.getState();
    expect(s.response).toMatchObject({ status: 200, statusText: "200 OK", bodyBytes: 12, elapsedMs: 42 });
    expect(s.history).toHaveLength(1);
    expect(s.history[0].requestText).toBe(RAW_REQ);
    expect(s.sending).toBe(false);
  });

  it("报文解析失败不发起请求并置错误", async () => {
    useRepeaterStore.getState().setRequestText("not-a-request");
    const ok = await useRepeaterStore.getState().send();
    expect(ok).toBe(false);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(useRepeaterStore.getState().error).toContain("请求首行");
  });

  it("接口失败返回 false、置错误且不写历史", async () => {
    fetchMock.mockRejectedValue(new Error("请求失败"));
    useRepeaterStore.getState().seedFromEvidence(exchange(), RAW_REQ);
    const ok = await useRepeaterStore.getState().send();
    expect(ok).toBe(false);
    expect(useRepeaterStore.getState().history).toHaveLength(0);
    expect(useRepeaterStore.getState().error).toContain("请求失败");
    expect(useRepeaterStore.getState().sending).toBe(false);
  });

  it("server 返回 error 字段(网络层失败)也算一次发送记录", async () => {
    fetchMock.mockImplementation(() =>
      Promise.resolve(jsonResponse(200, sendPayload({ status: 0, status_text: "", error: "Get http://x: dial fail" }))),
    );
    useRepeaterStore.getState().seedFromEvidence(exchange(), RAW_REQ);
    const ok = await useRepeaterStore.getState().send();
    expect(ok).toBe(true);
    expect(useRepeaterStore.getState().response?.error).toContain("dial fail");
    expect(useRepeaterStore.getState().history).toHaveLength(1);
  });

  it("历史封顶 20 条(最旧先出)", async () => {
    useRepeaterStore.getState().seedFromEvidence(exchange(), RAW_REQ);
    for (let i = 0; i < REPEATER_MAX_HISTORY + 3; i += 1) {
      await useRepeaterStore.getState().send();
    }
    const history = useRepeaterStore.getState().history;
    expect(history).toHaveLength(REPEATER_MAX_HISTORY);
  });
});

describe("localStorage 持久化", () => {
  it("seed/send 后工作台落盘,重启后 hydrate 恢复", async () => {
    useRepeaterStore.getState().seedFromEvidence(exchange(), RAW_REQ);
    await useRepeaterStore.getState().send();
    const saved = JSON.parse(localStorage.getItem(REPEATER_STORAGE_KEY)!);
    expect(saved.version).toBe(1);
    expect(saved.requestText).toBe(RAW_REQ);
    expect(saved.history).toHaveLength(1);
    expect(saved.history[0].response.status).toBe(200);
    expect(saved.useRecordingProxy).toBe(true);

    // 模拟重启:内存清空后 hydrate 从 localStorage 恢复
    useRepeaterStore.setState({ hydrated: false, requestText: "", history: [], response: null });
    useRepeaterStore.getState().hydrate();
    const s = useRepeaterStore.getState();
    expect(s.hydrated).toBe(true);
    expect(s.requestText).toBe(RAW_REQ);
    expect(s.history).toHaveLength(1);
    expect(s.response?.status).toBe(200);
    // hydrate 幂等
    useRepeaterStore.getState().hydrate();
    expect(useRepeaterStore.getState().history).toHaveLength(1);
  });

  it("无存档时 hydrate 初始化空草稿", () => {
    useRepeaterStore.getState().hydrate();
    const s = useRepeaterStore.getState();
    expect(s.hydrated).toBe(true);
    expect(s.requestText).toBe("");
    expect(s.history).toHaveLength(0);
    expect(s.parsed).toBeNull();
  });

  it("损坏存档回退空草稿", () => {
    localStorage.setItem(REPEATER_STORAGE_KEY, "{broken");
    useRepeaterStore.getState().reset();
    useRepeaterStore.getState().hydrate();
    expect(useRepeaterStore.getState().requestText).toBe("");
    expect(useRepeaterStore.getState().error).toBeNull();
  });

  it("restoreHistory 还原请求与响应;clearHistory 清历史并同步落盘", async () => {
    useRepeaterStore.getState().seedFromEvidence(exchange(), RAW_REQ);
    await useRepeaterStore.getState().send();
    const entryId = useRepeaterStore.getState().history[0].id;
    // 改掉草稿后从历史还原
    useRepeaterStore.getState().setRequestText("GET /other HTTP/1.1\nHost: other.test\n\n");
    useRepeaterStore.getState().restoreHistory(entryId);
    expect(useRepeaterStore.getState().requestText).toBe(RAW_REQ);
    expect(useRepeaterStore.getState().response?.status).toBe(200);
    useRepeaterStore.getState().clearHistory();
    expect(useRepeaterStore.getState().history).toHaveLength(0);
    expect(JSON.parse(localStorage.getItem(REPEATER_STORAGE_KEY)!).history).toHaveLength(0);
  });
});
