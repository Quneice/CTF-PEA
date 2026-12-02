// stores/useTaskReportStore.tsx — 任务报告(GET /api/report?task=<id>) + 手动重新生成。
// GET 三态:text/markdown 原文 / {"status":"generating"} JSON(进入轮询) / 错误信封。
// markdown 原文与 JSON 都不走 lib/api 的 api<T>()(会 JSON.parse),按 apiDownload 的
// 约定直接 fetch + token,按 Content-Type 区分形态,错误时归一化为 ApiError 语义。
import { create } from "zustand";
import { apiBase, ApiError, getApiToken } from "../lib/api";

const REPORT_POLL_MS = 1000;
const REPORT_FIRST_POLL_MS = 250; // 首查更快:模板生成通常在秒级完成
let pollTimer: ReturnType<typeof setTimeout> | null = null;

function stopPolling() {
  if (pollTimer !== null) {
    clearTimeout(pollTimer);
    pollTimer = null;
  }
}

function errorMessage(e: unknown): string {
  if (e instanceof ApiError) return e.message;
  if (e instanceof Error) return e.message;
  return "网络请求失败";
}

/** 单次拉取:markdown 原文 / null=generating 继续 / ""=未知 JSON 形态。 */
async function fetchOnce(taskId: string): Promise<string | null> {
  const headers: Record<string, string> = { Accept: "text/markdown, application/json, */*" };
  const token = getApiToken();
  if (token) headers.Authorization = `Bearer ${token}`;
  const res = await fetch(`${apiBase()}/api/report?task=${encodeURIComponent(taskId)}`, { headers });
  if (!res.ok) {
    const raw = await res.text().catch(() => "");
    let message = res.statusText || "加载失败";
    try {
      const env = raw ? (JSON.parse(raw) as { error?: unknown }) : null;
      if (typeof env?.error === "string") message = env.error;
    } catch {
      // 非 JSON 错误体 → 状态文案兜底
    }
    throw new ApiError(res.status, `http_${res.status}`, message);
  }
  const ct = res.headers.get("Content-Type") ?? "";
  const body = await res.text();
  if (ct.includes("application/json")) {
    try {
      const env = JSON.parse(body) as { status?: string };
      if (env?.status === "generating") return null;
    } catch {
      // 落到下方按空文本处理
    }
    return "";
  }
  return body;
}

function schedulePoll(taskId: string, delay = REPORT_FIRST_POLL_MS) {
  stopPolling();
  pollTimer = setTimeout(async () => {
    pollTimer = null;
    try {
      const text = await fetchOnce(taskId);
      if (text === null) {
        schedulePoll(taskId, REPORT_POLL_MS); // 仍在生成,按常规间隔继续
        return;
      }
      useTaskReportStore.setState({ generating: false, text });
    } catch (e) {
      useTaskReportStore.setState({ generating: false, error: errorMessage(e) });
    }
  }, delay);
}

interface TaskReportState {
  taskId: string | null;
  text: string;
  loading: boolean;
  generating: boolean;
  error: string | null;
  load: (taskId: string) => Promise<void>;
  generate: (taskId: string) => Promise<void>;
  reset: () => void;
}

export const useTaskReportStore = create<TaskReportState>()((set) => ({
  taskId: null,
  text: "",
  loading: false,
  generating: false,
  error: null,

  load: async (taskId) => {
    stopPolling();
    set({ loading: true, taskId, error: null, generating: false });
    try {
      const text = await fetchOnce(taskId);
      if (text === null) {
        set({ loading: false, generating: true });
        schedulePoll(taskId);
        return;
      }
      set({ loading: false, text });
    } catch (e) {
      set({ loading: false, text: "", error: errorMessage(e) });
    }
  },

  generate: async (taskId) => {
    stopPolling();
    set({ taskId, generating: true, error: null, text: "", loading: false });
    const headers: Record<string, string> = { "Content-Type": "application/json" };
    const token = getApiToken();
    if (token) headers.Authorization = `Bearer ${token}`;
    try {
      const res = await fetch(
        `${apiBase()}/api/tasks/${encodeURIComponent(taskId)}/report/generate`,
        { method: "POST", headers },
      );
      if (!res.ok) {
        const raw = await res.text().catch(() => "");
        let message = res.statusText || "生成失败";
        try {
          const env = raw ? (JSON.parse(raw) as { error?: unknown }) : null;
          if (typeof env?.error === "string") message = env.error;
        } catch {
          // 非 JSON 错误体 → 状态文案兜底
        }
        throw new ApiError(res.status, `http_${res.status}`, message);
      }
      schedulePoll(taskId);
    } catch (e) {
      set({ generating: false, error: errorMessage(e) });
    }
  },

  reset: () => {
    stopPolling();
    set({ taskId: null, text: "", loading: false, generating: false, error: null });
  },
}));
