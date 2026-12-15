import { create } from "zustand";
import { ApiError, api } from "@/lib/api";
import type { TunStatus } from "@/lib/types";

interface TunState {
  status: TunStatus | null;
  loading: boolean;
  busy: boolean;
  error: string | null;
  errorCode: string | null;
  load: () => Promise<void>;
  enable: () => Promise<TunStatus>;
  disable: () => Promise<TunStatus>;
  saveMihomoPath: (path: string) => Promise<TunStatus>;
  reset: () => void;
}

function errMessage(e: unknown, fallback: string): string {
  if (e instanceof ApiError) return e.message || fallback;
  if (e instanceof Error) return e.message || fallback;
  return fallback;
}

function errCode(e: unknown): string | null {
  return e instanceof ApiError ? e.code : null;
}

const initial = {
  status: null as TunStatus | null,
  loading: false,
  busy: false,
  error: null as string | null,
  errorCode: null as string | null,
};

export const useTunStore = create<TunState>()((set) => ({
  ...initial,

  load: async () => {
    set({ loading: true });
    try {
      const status = await api<TunStatus>("/api/tun/status");
      set({ status, loading: false, error: null, errorCode: null });
    } catch (e) {
      set({ loading: false, error: errMessage(e, "TUN 状态加载失败"), errorCode: errCode(e) });
    }
  },

  enable: async () => {
    set({ busy: true, error: null, errorCode: null });
    try {
      const status = await api<TunStatus>("/api/tun/enable", { method: "POST", body: "{}" });
      set({ status, busy: false });
      return status;
    } catch (e) {
      set({ busy: false, error: errMessage(e, "开启 TUN 失败"), errorCode: errCode(e) });
      throw e;
    }
  },

  disable: async () => {
    set({ busy: true, error: null, errorCode: null });
    try {
      const status = await api<TunStatus>("/api/tun/disable", { method: "POST", body: "{}" });
      set({ status, busy: false });
      return status;
    } catch (e) {
      set({ busy: false, error: errMessage(e, "关闭 TUN 失败"), errorCode: errCode(e) });
      throw e;
    }
  },

  saveMihomoPath: async (path: string) => {
    set({ busy: true, error: null, errorCode: null });
    try {
      const status = await api<TunStatus>("/api/tun/settings", {
        method: "PUT",
        body: JSON.stringify({ mihomo_path: path }),
      });
      set({ status, busy: false });
      return status;
    } catch (e) {
      set({ busy: false, error: errMessage(e, "保存 mihomo 路径失败"), errorCode: errCode(e) });
      throw e;
    }
  },

  reset: () => set({ ...initial }),
}));
