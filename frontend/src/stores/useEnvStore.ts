// stores/useEnvStore.ts — 运行环境依赖探测(/api/desktop/env,server/desktop_extras.go)。
import { create } from "zustand";
import { ApiError, api } from "../lib/api";

export interface EnvTool {
  name: string;
  found: boolean;
  path: string;
  version: string;
}

interface EnvState {
  tools: EnvTool[];
  loading: boolean;
  error: string | null;
  load: () => Promise<void>;
}

export const useEnvStore = create<EnvState>()((set) => ({
  tools: [],
  loading: false,
  error: null,

  load: async () => {
    set({ loading: true, error: null });
    try {
      const r = await api<{ tools: EnvTool[] }>("/api/desktop/env");
      set({ tools: r.tools ?? [], loading: false });
    } catch (e) {
      set({ loading: false, error: e instanceof ApiError ? e.message : "探测失败" });
    }
  },
}));
