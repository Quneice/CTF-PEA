// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import SearchEngineCard from "../SearchEngineCard";
import { setApiBase, setApiToken } from "@/lib/api";

// 契约(server/search_engines.go,已 grep 核实):
// - GET /api/settings/search-engines → {fofa:{email,key_masked,configured},hunter:{...},...}(key 永远脱敏)
// - PUT 同路径,body 平台→{字段:值};省略/null = 保留原值,"" = 清除 → 保存时只提交改动字段
// - POST /api/settings/search-engines/{engine}/test → {ok, total?, error?}(200 体内 ok=false 表失败)
function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}

const BASE = "http://127.0.0.1:18787";

function settingsBody() {
  return jsonResponse(200, {
    fofa: { email: "ops@example.com", key_masked: "****abcd", configured: true },
    hunter: { username: "", api_key_masked: "", configured: false },
    quake: { token_masked: "", configured: false },
    shodan: { api_key_masked: "", configured: false },
  });
}

describe("SearchEngineCard", () => {
  beforeEach(() => {
    setApiBase(BASE);
    setApiToken("t");
  });
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it("渲染四平台表单并回显已配置状态(masked)", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn((input: RequestInfo | URL) => {
        if (String(input).endsWith("/api/settings/search-engines")) return Promise.resolve(settingsBody());
        return Promise.resolve(jsonResponse(200, {}));
      }),
    );
    render(<SearchEngineCard />);
    // email/key 是 input value,经 labelText 断言
    await waitFor(() => expect((screen.getByLabelText("FOFA Email") as HTMLInputElement).value).toBe("ops@example.com"));
    expect(screen.getByText(/FOFA/)).toBeDefined();
    expect(screen.getByText(/Hunter/)).toBeDefined();
    expect(screen.getByText(/Quake/)).toBeDefined();
    expect(screen.getByText(/Shodan/)).toBeDefined();
    expect((screen.getByLabelText("FOFA Key") as HTMLInputElement).value).toBe("****abcd");
    // masked 值回显,完整 key 不出现
    expect(screen.queryByDisplayValue(/fofa-key-abcd/)).toBeNull();
  });

  it("保存只提交改动平台与字段,未改动字段以 null 保留", async () => {
    const fetchMock = vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
      if (String(input).endsWith("/api/settings/search-engines") && (init?.method ?? "GET") === "GET") {
        return Promise.resolve(settingsBody());
      }
      return Promise.resolve(jsonResponse(200, { ok: true }));
    });
    vi.stubGlobal("fetch", fetchMock);
    render(<SearchEngineCard />);
    await waitFor(() => expect((screen.getByLabelText("FOFA Email") as HTMLInputElement).value).toBe("ops@example.com"));

    // 只改 Hunter key;FOFA 输入框仍是 masked 值 → 视为未改动
    fireEvent.change(screen.getByLabelText(/Hunter.*api.?key/i), { target: { value: "new-hunter-key" } });
    fireEvent.click(screen.getByRole("button", { name: /保存/ }));

    await waitFor(() => {
      expect(fetchMock.mock.calls.some(([p, i]) => String(p).endsWith("/search-engines") && (i as RequestInit).method === "PUT")).toBe(true);
    });
    const putCall = fetchMock.mock.calls.find(([p, i]) => String(p).endsWith("/search-engines") && (i as RequestInit).method === "PUT");
    const body = JSON.parse(String((putCall?.[1] as RequestInit).body));
    expect(body.fofa).toEqual({ email: null, key: null });
    expect(body.hunter).toEqual({ username: null, api_key: "new-hunter-key" });
    expect(body.quake).toEqual({ token: null });
    expect(body.shodan).toEqual({ api_key: null });
  });

  it("测试连接调用对应引擎端点", async () => {
    const fetchMock = vi.fn((input: RequestInfo | URL) => {
      if (String(input).endsWith("/api/settings/search-engines")) return Promise.resolve(settingsBody());
      if (String(input).endsWith("/fofa/test")) return Promise.resolve(jsonResponse(200, { ok: true, total: 42 }));
      return Promise.resolve(jsonResponse(200, {}));
    });
    vi.stubGlobal("fetch", fetchMock);
    render(<SearchEngineCard />);
    await waitFor(() => expect(screen.getByText(/FOFA/)).toBeDefined());

    // 四个平台都有「测试连接」,取第一个(FOFA 卡)
    const testButtons = screen.getAllByRole("button", { name: "测试连接" });
    expect(testButtons.length).toBe(4);
    fireEvent.click(testButtons[0]);
    await waitFor(() => {
      expect(fetchMock.mock.calls.some(([p]) => String(p).endsWith("/fofa/test"))).toBe(true);
    });
  });
});
