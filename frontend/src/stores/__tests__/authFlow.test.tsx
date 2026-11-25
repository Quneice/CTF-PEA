// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import LoginPage from "../../pages/LoginPage";
import SetupPage from "../../pages/SetupPage";
import { setApiToken, useAuthStore } from "../useAuthStore";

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
  cleanup();
  vi.unstubAllGlobals();
});

describe("SetupPage", () => {
  it("两次密码不一致 → 页面报错且不发请求", async () => {
    useAuthStore.setState({ status: "setup" });
    render(<SetupPage />);
    const user = userEvent.setup();
    await user.type(screen.getByLabelText("设置密码"), "pw123456");
    await user.type(screen.getByLabelText("确认密码"), "pw999999");
    await user.click(screen.getByRole("button", { name: "完成初始化" }));
    expect(screen.getByText("两次输入的密码不一致")).toBeTruthy();
    expect(fetchMock).not.toHaveBeenCalled();
    expect(useAuthStore.getState().status).toBe("setup");
  });

  it("密码过短 → 页面报错且不发请求", async () => {
    useAuthStore.setState({ status: "setup" });
    render(<SetupPage />);
    const user = userEvent.setup();
    await user.type(screen.getByLabelText("设置密码"), "pw123");
    await user.type(screen.getByLabelText("确认密码"), "pw123");
    await user.click(screen.getByRole("button", { name: "完成初始化" }));
    expect(screen.getByText("密码长度至少 8 位")).toBeTruthy();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("合法密码 → POST /api/auth/init → store 进入 ready", async () => {
    useAuthStore.setState({ status: "setup" });
    fetchMock.mockResolvedValue(jsonResponse(200, { token: "jwt-init" }));
    render(<SetupPage />);
    const user = userEvent.setup();
    await user.type(screen.getByLabelText("设置密码"), "pw123456");
    await user.type(screen.getByLabelText("确认密码"), "pw123456");
    await user.click(screen.getByRole("button", { name: "完成初始化" }));
    await waitFor(() => expect(useAuthStore.getState().status).toBe("ready"));
    expect(fetchMock.mock.calls[0][0]).toContain("/api/auth/init");
    const init = fetchMock.mock.calls[0][1];
    expect(JSON.parse(String(init?.body))).toEqual({ password: "pw123456" });
    expect(useAuthStore.getState().token).toBe("jwt-init");
  });

  it("服务端拒绝(已设置)→ 渲染错误消息并留在 setup", async () => {
    useAuthStore.setState({ status: "setup" });
    fetchMock.mockResolvedValue(jsonResponse(403, { error: "密码已设置", code: "password_already_set" }));
    render(<SetupPage />);
    const user = userEvent.setup();
    await user.type(screen.getByLabelText("设置密码"), "pw123456");
    await user.type(screen.getByLabelText("确认密码"), "pw123456");
    await user.click(screen.getByRole("button", { name: "完成初始化" }));
    await waitFor(() => expect(screen.getByText("密码已设置")).toBeTruthy());
    expect(useAuthStore.getState().status).toBe("setup");
  });
});

describe("LoginPage", () => {
  it("提交 → POST /api/auth/login(username 固定 CTF-PENTEST)→ ready", async () => {
    useAuthStore.setState({ status: "login" });
    fetchMock.mockResolvedValue(jsonResponse(200, { token: "jwt-login" }));
    render(<LoginPage />);
    const user = userEvent.setup();
    await user.type(screen.getByLabelText("管理员密码"), "pw123456");
    await user.click(screen.getByRole("button", { name: "登录" }));
    await waitFor(() => expect(useAuthStore.getState().status).toBe("ready"));
    expect(fetchMock.mock.calls[0][0]).toContain("/api/auth/login");
    const init = fetchMock.mock.calls[0][1];
    expect(JSON.parse(String(init?.body))).toEqual({ username: "CTF-PENTEST", password: "pw123456" });
  });

  it("凭证错误 → 渲染错误消息并留在 login", async () => {
    useAuthStore.setState({ status: "login" });
    fetchMock.mockResolvedValue(jsonResponse(401, { error: "用户名或密码错误", code: "invalid_credentials" }));
    render(<LoginPage />);
    const user = userEvent.setup();
    await user.type(screen.getByLabelText("管理员密码"), "wrong-pass");
    await user.click(screen.getByRole("button", { name: "登录" }));
    await waitFor(() => expect(screen.getByText("用户名或密码错误")).toBeTruthy());
    expect(useAuthStore.getState().status).toBe("login");
  });
});
