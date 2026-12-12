// stores/useAssetCategoriesStore.ts — 资产分类(全局目录 + 单资产关联)。
import { create } from "zustand";
import {
  ApiError,
  getAssetCategoriesForAsset,
  listAssetCategories,
  setAssetCategories,
} from "../lib/api";
import { mapAssetCategory, type RawAssetCategory } from "../lib/assetMappers";
import type { AssetCategory } from "../lib/types";
import { useToastStore } from "./useToastStore";

interface AssetCategoriesState {
  categories: AssetCategory[];
  catalog: AssetCategory[];
  loading: boolean;
  saving: boolean;
  error: string | null;
  loadForAsset: (assetId: number) => Promise<void>;
  loadCatalog: (companyId?: number) => Promise<void>;
  saveForAsset: (assetId: number, categoryIds: number[]) => Promise<boolean>;
  reset: () => void;
}

function messageOf(err: unknown, fallback: string): string {
  return err instanceof ApiError || err instanceof Error ? err.message : fallback;
}

function toast(message: string) {
  if (typeof window !== "undefined") useToastStore.getState().push(message, "error");
}

export const useAssetCategoriesStore = create<AssetCategoriesState>()((set) => ({
  categories: [],
  catalog: [],
  loading: false,
  saving: false,
  error: null,

  loadForAsset: async (assetId) => {
    set({ loading: true, error: null });
    try {
      const raw = (await getAssetCategoriesForAsset(assetId)) as RawAssetCategory[];
      set({ categories: raw.map(mapAssetCategory), loading: false });
    } catch (err) {
      const message = messageOf(err, "加载资产分类失败");
      toast(message);
      set({ categories: [], loading: false, error: message });
    }
  },

  loadCatalog: async (companyId) => {
    try {
      const raw = (await listAssetCategories(companyId)) as RawAssetCategory[];
      set({ catalog: raw.map(mapAssetCategory), error: null });
    } catch (err) {
      const message = messageOf(err, "加载分类目录失败");
      toast(message);
      set({ catalog: [], error: message });
    }
  },

  saveForAsset: async (assetId, categoryIds) => {
    set({ saving: true, error: null });
    try {
      const raw = (await setAssetCategories(assetId, categoryIds)) as RawAssetCategory[];
      set({ categories: raw.map(mapAssetCategory), saving: false });
      return true;
    } catch (err) {
      const message = messageOf(err, "保存资产分类失败");
      toast(message);
      set({ saving: false, error: message });
      return false;
    }
  },

  reset: () => set({ categories: [], catalog: [], loading: false, saving: false, error: null }),
}));
