// stores/useAssetStatusStore.ts — 资产在线/活跃状态与历史。
import { create } from "zustand";
import {
  ApiError,
  getAssetStatus,
  getAssetStatusEvents,
  putAssetStatus,
  type AssetStatusPatch,
} from "../lib/api";
import { mapAssetStatus, mapAssetStatusEvent, type RawAssetStatusEvent } from "../lib/assetMappers";
import type { AssetStatus, AssetStatusEvent } from "../lib/types";
import { useToastStore } from "./useToastStore";

interface AssetStatusState {
  status: AssetStatus | null;
  events: AssetStatusEvent[];
  loading: boolean;
  saving: boolean;
  error: string | null;
  loadStatus: (id: number) => Promise<void>;
  loadEvents: (id: number, limit?: number) => Promise<void>;
  saveStatus: (id: number, patch: AssetStatusPatch) => Promise<boolean>;
  reset: () => void;
}

function messageOf(err: unknown, fallback: string): string {
  return err instanceof ApiError || err instanceof Error ? err.message : fallback;
}

function toast(message: string) {
  if (typeof window !== "undefined") useToastStore.getState().push(message, "error");
}

export const useAssetStatusStore = create<AssetStatusState>()((set) => ({
  status: null,
  events: [],
  loading: false,
  saving: false,
  error: null,

  loadStatus: async (id) => {
    set({ loading: true, error: null });
    try {
      set({ status: mapAssetStatus(await getAssetStatus(id)), loading: false });
    } catch (err) {
      const message = messageOf(err, "加载资产状态失败");
      toast(message);
      set({ status: null, loading: false, error: message });
    }
  },

  loadEvents: async (id, limit = 100) => {
    try {
      const raw = (await getAssetStatusEvents(id, limit)) as RawAssetStatusEvent[];
      set({ events: raw.map(mapAssetStatusEvent), error: null });
    } catch (err) {
      const message = messageOf(err, "加载状态历史失败");
      toast(message);
      set({ events: [], error: message });
    }
  },

  saveStatus: async (id, patch) => {
    set({ saving: true, error: null });
    try {
      set({ status: mapAssetStatus(await putAssetStatus(id, patch)), saving: false });
      return true;
    } catch (err) {
      const message = messageOf(err, "保存资产状态失败");
      toast(message);
      set({ saving: false, error: message });
      return false;
    }
  },

  reset: () => set({ status: null, events: [], loading: false, saving: false, error: null }),
}));
