// stores/useTaskReportStore.tsx — 任务报告(GET /api/report?task=<id>)。
// 该端点直接返回 text/markdown 原文(server getReport:Content-Type text/markdown),
// 不是 JSON 信封,因此不走 lib/api 的 api<T>()(会 JSON.parse),按 apiDownload 的
// 约定直接 fetch + token,错误时再按 {error,code} 信封归一化为 ApiError 语义。
import { create } from "zustand";
import { apiBase, ApiError, getApiToken } from "../lib/api";

interface TaskReportState {
  taskId: string | null;
  text: string;
  loading: boolean;
  error: string | null;
  load: (taskId: string) => Promise<void>;
  reset: () => void;
}

export const useTaskReportStore = create<TaskReportState>()((set) => ({
  taskId: null,
  text: "",
  loading: false,
  error: null,

  load: async (taskId) => {
    set({ loading: true, taskId, error: null });
    const headers: Record<string, string> = { Accept: "text/markdown, */*" };
    const token = getApiToken();
    if (token) headers.Authorization = `Bearer ${token}`;
    try {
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
      const text = await res.text();
      set({ text, loading: false });
    } catch (e) {
      set({
        loading: false,
        text: "",
        error: e instanceof ApiError ? e.message : e instanceof Error ? e.message : "网络请求失败",
      });
    }
  },

  reset: () => set({ taskId: null, text: "", loading: false, error: null }),
}));
