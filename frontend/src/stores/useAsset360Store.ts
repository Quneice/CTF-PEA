// stores/useAsset360Store.ts — 资产 360 详情聚合(GET /api/assets/{id}/360)。
import { create } from "zustand";
import { ApiError, getAsset360 } from "../lib/api";
import { mapAsset360 } from "../lib/assetMappers";
import type { Asset360 } from "../lib/types";
import { useToastStore } from "./useToastStore";

interface Asset360State {
  assetId: number | null;
  data: Asset360 | null;
  loading: boolean;
  error: string | null;
  load: (id: number) => Promise<void>;
  reset: () => void;
}

function pushError(message: string) {
  if (typeof window !== "undefined") {
    useToastStore.getState().push(message, "error");
  }
}

export const useAsset360Store = create<Asset360State>()((set) => ({
  assetId: null,
  data: null,
  loading: false,
  error: null,

  load: async (id) => {
    set({ assetId: id, loading: true, error: null });
    try {
      const raw = await getAsset360(id);
      set({ data: mapAsset360(raw), loading: false, error: null });
    } catch (err) {
      const message = err instanceof ApiError ? err.message : err instanceof Error ? err.message : "加载资产 360 失败";
      pushError(message);
      set({ data: null, loading: false, error: message });
    }
  },

  reset: () => set({ assetId: null, data: null, loading: false, error: null }),
}));
