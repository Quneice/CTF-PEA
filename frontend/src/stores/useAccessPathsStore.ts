// stores/useAccessPathsStore.ts — 跨域/横向访问路径。
import { create } from "zustand";
import {
  ApiError,
  listAccessPaths,
  updateAccessPathStatus,
  type AssetOpsListParams,
} from "../lib/api";
import { mapAccessPath, type RawAccessPath } from "../lib/assetMappers";
import type { AccessPath } from "../lib/types";
import { useToastStore } from "./useToastStore";

interface AccessPathsState {
  items: AccessPath[];
  loading: boolean;
  saving: boolean;
  error: string | null;
  load: (params?: AssetOpsListParams) => Promise<void>;
  updateStatus: (
    id: number,
    patch: { status?: string; availability?: string; reason?: string; source?: string },
  ) => Promise<boolean>;
  reset: () => void;
}

function messageOf(err: unknown, fallback: string): string {
  return err instanceof ApiError || err instanceof Error ? err.message : fallback;
}

function toast(message: string) {
  if (typeof window !== "undefined") useToastStore.getState().push(message, "error");
}

export const useAccessPathsStore = create<AccessPathsState>()((set, get) => ({
  items: [],
  loading: false,
  saving: false,
  error: null,

  load: async (params = {}) => {
    set({ loading: true, error: null });
    try {
      const raw = (await listAccessPaths(params)) as RawAccessPath[];
      set({ items: raw.map(mapAccessPath), loading: false });
    } catch (err) {
      const message = messageOf(err, "加载访问路径失败");
      toast(message);
      set({ items: [], loading: false, error: message });
    }
  },

  updateStatus: async (id, patch) => {
    set({ saving: true, error: null });
    try {
      await updateAccessPathStatus(id, patch);
      const current = get().items;
      set({
        items: current.map((p) =>
          p.id === id
            ? { ...p, status: patch.status ?? p.status, availability: patch.availability ?? p.availability }
            : p,
        ),
        saving: false,
      });
      return true;
    } catch (err) {
      const message = messageOf(err, "更新访问路径状态失败");
      toast(message);
      set({ saving: false, error: message });
      return false;
    }
  },

  reset: () => set({ items: [], loading: false, saving: false, error: null }),
}));
