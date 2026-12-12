// @vitest-environment jsdom
// appBootFail.test.tsx — App 启动失败页契约(backlog #18):
// BackendAddr() 为空(Boot 失败,典型=端口被旧实例占用)时:
// - 渲染失败页而非路由(绝不带着空 apiBase 让请求打到 assetserver 吃 404)
// - 展示 BootError 的占用者信息 + 「退出旧实例」指引
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import App from "@/App";

function stubBackend(addr: string, bootErr = "") {
  (window as unknown as { go: unknown }).go = {
    main: { App: { BackendAddr: async () => addr, BootError: async () => bootErr, BootState: async () => (addr ? "ready" : "failed") } },
  };
}

beforeEach(() => {
  vi.restoreAllMocks();
});

afterEach(() => {
  cleanup();
  delete (window as unknown as { go?: unknown }).go;
});

describe("App 启动失败页", () => {
  it("BackendAddr 为空 → 失败页展示 BootError 与端口占用指引", async () => {
    stubBackend("", "listen 127.0.0.1:18787(占用者: CTF-PENTEST.exe (PID 123))");
    render(
      <MemoryRouter>
        <App />
      </MemoryRouter>,
    );
    // BootState=failed 后立即进入失败页,不再空等
    await waitFor(() => expect(screen.getByText("后端启动失败")).toBeTruthy(), { timeout: 4000 });
    expect(screen.getByText(/占用者: CTF-PENTEST\.exe/)).toBeTruthy();
    expect(screen.getByText(/退出旧的 CTF-PENTEST 实例/)).toBeTruthy();
  });

  it("BackendAddr 正常 → 不渲染失败页(走正常路由)", async () => {
    stubBackend("http://127.0.0.1:18787");
    render(
      <MemoryRouter>
        <App />
      </MemoryRouter>,
    );
    await new Promise((r) => setTimeout(r, 300));
    expect(screen.queryByText("后端启动失败")).toBeNull();
  });

  it("启动较慢(BootState=starting)时继续等待,不误报失败", async () => {
    let polls = 0;
    (window as unknown as { go: unknown }).go = {
      main: {
        App: {
          BackendAddr: async () => (polls >= 3 ? "http://127.0.0.1:18787" : ""),
          BootState: async () => {
            polls++;
            return polls >= 3 ? "ready" : "starting";
          },
          BootError: async () => "",
        },
      },
    };
    render(
      <MemoryRouter>
        <App />
      </MemoryRouter>,
    );
    await waitFor(() => expect(polls).toBeGreaterThanOrEqual(3), { timeout: 3000 });
    expect(screen.queryByText("后端启动失败")).toBeNull();
  });
});
