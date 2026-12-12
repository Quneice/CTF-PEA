import { describe, expect, it } from "vitest";
import { DEFAULT_BACKEND_ADDR, waitForBackend, type BackendBridge } from "../backendBoot";

function bridge(overrides: Partial<BackendBridge>): BackendBridge {
  return {
    BackendAddr: async () => "",
    BootState: async () => "starting",
    BootError: async () => "",
    ...overrides,
  };
}

const instantSleep = async () => {};

describe("waitForBackend", () => {
  it("启动中会继续轮询,后端就绪后返回地址", async () => {
    let polls = 0;
    const result = await waitForBackend(
      bridge({
        BootState: async () => {
          polls++;
          return polls >= 3 ? "ready" : "starting";
        },
        BackendAddr: async () => (polls >= 3 ? "http://127.0.0.1:18887" : ""),
      }),
      { intervalMs: 1, sleep: instantSleep, timeoutMs: 1000 },
    );
    expect(result.addr).toBe("http://127.0.0.1:18887");
    expect(result.error).toBe("");
    expect(polls).toBeGreaterThanOrEqual(3);
  });

  it("BootState=failed 时立即返回 BootError", async () => {
    const result = await waitForBackend(
      bridge({
        BootState: async () => "failed",
        BootError: async () => "listen 127.0.0.1:18887(占用者: CTF-PENTEST.exe (PID 1))",
      }),
      { intervalMs: 1, sleep: instantSleep, timeoutMs: 1000 },
    );
    expect(result.addr).toBe("");
    expect(result.error).toContain("占用者");
    expect(result.timedOut).toBe(false);
  });

  it("长时间处于 starting 时超时而不是误报失败", async () => {
    const result = await waitForBackend(bridge({}), { intervalMs: 1, sleep: instantSleep, timeoutMs: 5 });
    expect(result.addr).toBe("");
    expect(result.timedOut).toBe(true);
    expect(result.error).toContain("超时");
  });

  it("无 Wails 壳时回退到开发默认地址", async () => {
    const result = await waitForBackend(undefined);
    expect(result.addr).toBe(DEFAULT_BACKEND_ADDR);
  });
});
