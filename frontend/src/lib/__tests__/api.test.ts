import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ApiError, api, authStatus, initPassword, login, onUnauthorized, setApiBase, setApiToken } from "../api";

function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

const fetchMock = vi.fn<typeof fetch>();

beforeEach(() => {
  setApiBase("http://127.0.0.1:18787");
  setApiToken(null);
  vi.stubGlobal("fetch", fetchMock);
  fetchMock.mockReset();
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("api", () => {
  it("以 Bearer 头附带已设置的 token", async () => {
    setApiToken("jwt-1");
    fetchMock.mockResolvedValue(jsonResponse(200, { ok: true }));
    await api("/api/things");
    const init = fetchMock.mock.calls[0][1];
    expect(init?.headers).toMatchObject({ Authorization: "Bearer jwt-1" });
    expect(fetchMock.mock.calls[0][0]).toBe("http://127.0.0.1:18787/api/things");
  });

  it("无 token 时不附 Authorization 头", async () => {
    fetchMock.mockResolvedValue(jsonResponse(200, {}));
    await api("/api/things");
    const headers = fetchMock.mock.calls[0][1]?.headers as Record<string, string>;
    expect(headers["Authorization"]).toBeUndefined();
  });

  it("解析 2xx JSON 并返回", async () => {
    fetchMock.mockResolvedValue(jsonResponse(200, { list: [1, 2] }));
    await expect(api<{ list: number[] }>("/api/x")).resolves.toEqual({ list: [1, 2] });
  });

  it("非 2xx 抛出 ApiError(携带 status/code/message/params)", async () => {
    fetchMock.mockResolvedValue(
      jsonResponse(400, { error: "密码长度至少 8 位", code: "password_too_short", params: { min: 8 } }),
    );
    const err = (await api("/api/auth/init", { method: "POST" }).catch((e) => e)) as ApiError;
    expect(err).toBeInstanceOf(ApiError);
    expect(err.status).toBe(400);
    expect(err.code).toBe("password_too_short");
    expect(err.message).toBe("密码长度至少 8 位");
    expect(err.params).toEqual({ min: 8 });
  });

  it("401 token_expired 清除 token 并通知监听者", async () => {
    setApiToken("jwt-stale");
    const seen: string[] = [];
    const off = onUnauthorized(() => seen.push("fired"));
    fetchMock.mockResolvedValue(jsonResponse(401, { error: "token 无效或已过期", code: "token_expired" }));
    await expect(api("/api/tasks")).rejects.toBeInstanceOf(ApiError);
    expect(seen).toEqual(["fired"]);
    // 已清除:后续请求不再带 token
    fetchMock.mockResolvedValue(jsonResponse(200, {}));
    await api("/api/tasks");
    const headers = fetchMock.mock.calls[1][1]?.headers as Record<string, string>;
    expect(headers["Authorization"]).toBeUndefined();
    off();
  });

  it("网络失败归一化为 status=0 / code=network_error", async () => {
    fetchMock.mockRejectedValue(new TypeError("Failed to fetch"));
    const err = (await api("/api/x").catch((e) => e)) as ApiError;
    expect(err).toBeInstanceOf(ApiError);
    expect(err.status).toBe(0);
    expect(err.code).toBe("network_error");
  });
});

describe("auth helpers", () => {
  it("authStatus 返回 initialized 字段", async () => {
    fetchMock.mockResolvedValue(jsonResponse(200, { initialized: true }));
    await expect(authStatus()).resolves.toEqual({ initialized: true });
    expect(fetchMock.mock.calls[0][0]).toBe("http://127.0.0.1:18787/api/auth/status");
  });

  it("login 发送 username/password 并返回 token", async () => {
    fetchMock.mockResolvedValue(jsonResponse(200, { token: "jwt-9" }));
    await expect(login("CTF-PENTEST", "pw123456")).resolves.toEqual({ token: "jwt-9" });
    const init = fetchMock.mock.calls[0][1];
    expect(init?.method).toBe("POST");
    expect(JSON.parse(String(init?.body))).toEqual({ username: "CTF-PENTEST", password: "pw123456" });
  });

  it("initPassword 发送 password 并返回 token", async () => {
    fetchMock.mockResolvedValue(jsonResponse(200, { token: "jwt-new" }));
    await expect(initPassword("pw123456")).resolves.toEqual({ token: "jwt-new" });
    const init = fetchMock.mock.calls[0][1];
    expect(init?.method).toBe("POST");
    expect(JSON.parse(String(init?.body))).toEqual({ password: "pw123456" });
  });
});
