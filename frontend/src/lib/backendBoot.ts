// 桌面壳启动等待:Wails startup 里 desktop.Boot 可能要做大库迁移/回填,
// 前端不能只等一两秒就判失败。这里轮询 BootState/BackendAddr:
// - addr 非空 → 就绪
// - state=failed → 取 BootError 展示
// - 仍在 starting → 继续等,直到超时(默认 5 分钟)
export interface BackendBridge {
  BackendAddr: () => Promise<string>;
  BootState: () => Promise<string>;
  BootError: () => Promise<string>;
}

export interface BackendWaitResult {
  addr: string;
  error: string;
  timedOut: boolean;
}

/** 纯浏览器开发模式(无 Wails 壳)直连的默认后端地址。 */
export const DEFAULT_BACKEND_ADDR = "http://127.0.0.1:18887";

const BOOT_TIMEOUT_MS = 5 * 60_000;
const BOOT_POLL_MS = 300;

export async function waitForBackend(
  bridge: BackendBridge | undefined,
  opts: { timeoutMs?: number; intervalMs?: number; sleep?: (ms: number) => Promise<void> } = {},
): Promise<BackendWaitResult> {
  if (!bridge) return { addr: DEFAULT_BACKEND_ADDR, error: "", timedOut: false };

  const timeoutMs = opts.timeoutMs ?? BOOT_TIMEOUT_MS;
  const intervalMs = opts.intervalMs ?? BOOT_POLL_MS;
  const sleep = opts.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  const deadline = Date.now() + timeoutMs;

  while (true) {
    let state = "starting";
    try {
      state = await bridge.BootState();
    } catch {
      // Wails 绑定尚未就绪:按 starting 继续等
    }
    let addr = "";
    try {
      addr = await bridge.BackendAddr();
    } catch {
      // 同上
    }
    if (addr) return { addr, error: "", timedOut: false };
    if (state === "failed") {
      let error = "";
      try {
        error = await bridge.BootError();
      } catch {
        // 保留空错误,由失败页给通用提示
      }
      return { addr: "", error, timedOut: false };
    }
    if (Date.now() >= deadline) {
      return {
        addr: "",
        error: "后端启动超时（数据库迁移可能仍在进行），请稍后点击重试。",
        timedOut: true,
      };
    }
    await sleep(intervalMs);
  }
}
