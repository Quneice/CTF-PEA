// stores/useAssetCredentialsStore.ts — 凭据库(明文,供手动测试复用)。
import { create } from "zustand";
import {
  ApiError,
  listAssetCredentials,
  recordCredentialUsage,
  type AssetOpsListParams,
} from "../lib/api";
import { mapAssetCredential, type RawAssetCredential } from "../lib/assetMappers";
import type { AssetCredential } from "../lib/types";
import { useToastStore } from "./useToastStore";

interface CredentialsState {
  items: AssetCredential[];
  loading: boolean;
  error: string | null;
  load: (params?: AssetOpsListParams) => Promise<void>;
  recordUsage: (
    credentialId: number,
    body: { assetId?: number; serviceAssetId?: number; useMethod?: string; result?: string; notes?: string },
  ) => Promise<boolean>;
  reset: () => void;
}

function messageOf(err: unknown, fallback: string): string {
  return err instanceof ApiError || err instanceof Error ? err.message : fallback;
}

function toast(message: string) {
  if (typeof window !== "undefined") useToastStore.getState().push(message, "error");
}

export const useAssetCredentialsStore = create<CredentialsState>()((set) => ({
  items: [],
  loading: false,
  error: null,

  load: async (params = {}) => {
    set({ loading: true, error: null });
    try {
      const raw = (await listAssetCredentials(params)) as RawAssetCredential[];
      set({ items: raw.map(mapAssetCredential), loading: false });
    } catch (err) {
      const message = messageOf(err, "加载凭据失败");
      toast(message);
      set({ items: [], loading: false, error: message });
    }
  },

  recordUsage: async (credentialId, body) => {
    try {
      await recordCredentialUsage(credentialId, body);
      return true;
    } catch (err) {
      toast(messageOf(err, "记录凭据使用失败"));
      return false;
    }
  },

  reset: () => set({ items: [], loading: false, error: null }),
}));
