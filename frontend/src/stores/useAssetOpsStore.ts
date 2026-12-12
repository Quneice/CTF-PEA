// stores/useAssetOpsStore.ts — 权限 / 据点 / 攻击时间线 / 情报。
import { create } from "zustand";
import { ApiError, listAssetFootholds, listAssetPrivileges, listAttackSteps } from "../lib/api";
import {
  mapAssetFoothold,
  mapAssetPrivilege,
  mapAttackStep,
  type RawAssetFoothold,
  type RawAssetPrivilege,
  type RawAttackStep,
} from "../lib/assetMappers";
import type { AssetFoothold, AssetPrivilege, AttackStep } from "../lib/types";
import { useToastStore } from "./useToastStore";

interface AssetOpsState {
  privileges: AssetPrivilege[];
  footholds: AssetFoothold[];
  attackSteps: AttackStep[];
  loading: boolean;
  error: string | null;
  loadForAsset: (assetId: number) => Promise<void>;
  loadForTask: (taskId: number, limit?: number) => Promise<void>;
  reset: () => void;
}

function messageOf(err: unknown, fallback: string): string {
  return err instanceof ApiError || err instanceof Error ? err.message : fallback;
}

function toast(message: string) {
  if (typeof window !== "undefined") useToastStore.getState().push(message, "error");
}

export const useAssetOpsStore = create<AssetOpsState>()((set) => ({
  privileges: [],
  footholds: [],
  attackSteps: [],
  loading: false,
  error: null,

  loadForAsset: async (assetId) => {
    set({ loading: true, error: null });
    try {
      const [privileges, footholds, steps] = await Promise.all([
        listAssetPrivileges({ asset_id: assetId, limit: 200 }),
        listAssetFootholds({ asset_id: assetId, limit: 200 }),
        listAttackSteps({ asset_id: assetId, limit: 200 }),
      ]);
      set({
        privileges: (privileges as RawAssetPrivilege[]).map(mapAssetPrivilege),
        footholds: (footholds as RawAssetFoothold[]).map(mapAssetFoothold),
        attackSteps: (steps as RawAttackStep[]).map(mapAttackStep),
        loading: false,
      });
    } catch (err) {
      const message = messageOf(err, "加载攻防运营数据失败");
      toast(message);
      set({ privileges: [], footholds: [], attackSteps: [], loading: false, error: message });
    }
  },

  loadForTask: async (taskId, limit = 200) => {
    set({ loading: true, error: null });
    try {
      const [privileges, footholds, steps] = await Promise.all([
        listAssetPrivileges({ task_id: taskId, limit }),
        listAssetFootholds({ task_id: taskId, limit }),
        listAttackSteps({ task_id: taskId, limit }),
      ]);
      set({
        privileges: (privileges as RawAssetPrivilege[]).map(mapAssetPrivilege),
        footholds: (footholds as RawAssetFoothold[]).map(mapAssetFoothold),
        attackSteps: (steps as RawAttackStep[]).map(mapAttackStep),
        loading: false,
      });
    } catch (err) {
      const message = messageOf(err, "加载任务攻防数据失败");
      toast(message);
      set({ privileges: [], footholds: [], attackSteps: [], loading: false, error: message });
    }
  },

  reset: () => set({ privileges: [], footholds: [], attackSteps: [], loading: false, error: null }),
}));
