import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { setApiToken, useAuthStore } from "../useAuthStore";
import { ApiError } from "../../lib/api";

function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

const localStorageMock = (() => {
  const map = new Map<string, string>();
  return {
    getItem: (k: string) => map.get(k) ?? null,
    setItem: (k: string, v: string) => void map.set(k, v),
    removeItem: (k: string) => void map.delete(k),
    clear: () => void map.clear(),
  };
})();

const fetchMock = vi.fn<typeof fetch>();

beforeEach(() => {
  vi.stubGlobal("localStorage", localStorageMock);
  localStorageMock.clear();
  vi.stubGlobal("fetch", fetchMock);
  fetchMock.mockReset();
  useAuthStore.setState({ status: "checking", error: null, token: null });
  setApiToken(null);
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("useAuthStore.bootstrap", () => {
  it("密码未初始化 → setup", async () => {
    fetchMock.mockResolvedValue(jsonResponse(200, { initialized: false }));
    await useAuthStore.getState().bootstrap();
    expect(useAuthStore.getState().status).toBe("setup");
  });

  it("已初始化且无本地 token → login", async () => {
    fetchMock.mockResolvedValue(jsonResponse(200, { initialized: true }));
    await useAuthStore.getState().bootstrap();
    expect(useAuthStore.getState().status).toBe("login");
  });

  it("已初始化且有本地 token → ready", async () => {
    localStorageMock.setItem("ctf_pentest_token", "jwt-saved");
    fetchMock.mockResolvedValue(jsonResponse(200, { initialized: true }));
    await useAuthStore.getState().bootstrap();
    expect(useAuthStore.getState().status).toBe("ready");
    expect(useAuthStore.getState().token).toBe("jwt-saved");
  });

  it("已初始化但本地 token 失效(401)→ 回到 login", async () => {
    localStorageMock.setItem("ctf_pentest_token", "jwt-stale");
    fetchMock
      .mockResolvedValueOnce(jsonResponse(200, { initialized: true }))
      .mockResolvedValue(jsonResponse(401, { error: "token 无效或已过期", code: "token_expired" }));
    await useAuthStore.getState().bootstrap();
    // bootstrap 内用已存 token 探测一次,401 → 清 token 回 login
    expect(useAuthStore.getState().status).toBe("login");
    expect(localStorageMock.getItem("ctf_pentest_token")).toBeNull();
  });

  it("status 查询失败(DB 503/网络)→ error,绝不进入 setup", async () => {
    fetchMock.mockResolvedValue(jsonResponse(503, { error: "数据源不可用", code: "data_unavailable" }));
    await useAuthStore.getState().bootstrap();
    expect(useAuthStore.getState().status).toBe("error");
    expect(useAuthStore.getState().error).toBeTruthy();
  });
});

describe("useAuthStore 登录/设置/登出", () => {
  it("setup 成功 → ready 并持久化 token", async () => {
    fetchMock.mockResolvedValue(jsonResponse(200, { token: "jwt-new" }));
    await useAuthStore.getState().setup("pw123456");
    const s = useAuthStore.getState();
    expect(s.status).toBe("ready");
    expect(s.token).toBe("jwt-new");
    expect(localStorageMock.getItem("ctf_pentest_token")).toBe("jwt-new");
  });

  it("setup 失败 → 留在 setup 且带错误消息", async () => {
    fetchMock.mockResolvedValue(jsonResponse(403, { error: "密码已设置", code: "password_already_set" }));
    await useAuthStore.getState().setup("pw123456");
    const s = useAuthStore.getState();
    expect(s.status).toBe("setup");
    expect(s.error).toBe("密码已设置");
    expect(s.token).toBeNull();
  });

  it("login 成功 → ready 并持久化 token", async () => {
    fetchMock.mockResolvedValue(jsonResponse(200, { token: "jwt-login" }));
    await useAuthStore.getState().login("CTF-PENTEST", "pw123456");
    const s = useAuthStore.getState();
    expect(s.status).toBe("ready");
    expect(s.token).toBe("jwt-login");
    expect(localStorageMock.getItem("ctf_pentest_token")).toBe("jwt-login");
  });

  it("login 失败 → 留在 login 且带错误消息", async () => {
    fetchMock.mockResolvedValue(jsonResponse(401, { error: "用户名或密码错误", code: "invalid_credentials" }));
    await useAuthStore.getState().login("CTF-PENTEST", "wrong");
    const s = useAuthStore.getState();
    expect(s.status).toBe("login");
    expect(s.error).toBe("用户名或密码错误");
  });

  it("logout 清除 token 回 login", () => {
    useAuthStore.setState({ status: "ready", token: "jwt-x" });
    localStorageMock.setItem("ctf_pentest_token", "jwt-x");
    useAuthStore.getState().logout();
    expect(useAuthStore.getState().status).toBe("login");
    expect(useAuthStore.getState().token).toBeNull();
    expect(localStorageMock.getItem("ctf_pentest_token")).toBeNull();
  });
});

describe("useAuthStore 与 api 401 联动", () => {
  it("ready 状态下任意 API 401 → 自动回 login 并清 token", async () => {
    useAuthStore.setState({ status: "ready", token: "jwt-live" });
    localStorageMock.setItem("ctf_pentest_token", "jwt-live");
    setApiToken("jwt-live");
    fetchMock.mockResolvedValue(jsonResponse(401, { error: "token 无效或已过期", code: "token_expired" }));
    const { api } = await import("../../lib/api");
    await expect(api("/api/tasks")).rejects.toBeInstanceOf(ApiError);
    expect(useAuthStore.getState().status).toBe("login");
    expect(useAuthStore.getState().token).toBeNull();
    expect(localStorageMock.getItem("ctf_pentest_token")).toBeNull();
  });
});
