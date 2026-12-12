import { useState } from "react";
import type { AssetStatus } from "@/lib/types";
import { useAssetStatusStore } from "@/stores/useAssetStatusStore";
import AssetStatusBadge from "./AssetStatusBadge";

export default function AssetStatusPanel({
  assetId,
  status,
  onSaved,
}: {
  assetId: number;
  status?: AssetStatus;
  onSaved?: () => void;
}) {
  const saveStatus = useAssetStatusStore((s) => s.saveStatus);
  const saving = useAssetStatusStore((s) => s.saving);
  const [online, setOnline] = useState<string>(status?.onlineStatus ?? "unknown");
  const [activity, setActivity] = useState<string>(status?.activityLevel ?? "unknown");
  const [score, setScore] = useState(status?.activityScore ?? 0);

  const save = async () => {
    const ok = await saveStatus(assetId, {
      onlineStatus: online,
      activityLevel: activity,
      activityScore: Number(score) || 0,
      checkMethod: "manual",
    });
    if (ok) onSaved?.();
  };

  return (
    <section className="space-y-3 text-sm">
      <div className="flex flex-wrap items-center gap-2">
        <AssetStatusBadge status={status?.onlineStatus} />
        <span className="text-xs text-slate-500 dark:text-slate-400">
          活跃度 {status?.activityLevel ?? "unknown"} · {status?.activityScore ?? 0} 分
        </span>
        {status?.lastCheckedAt ? (
          <span className="text-xs text-slate-400">最近检测 {status.lastCheckedAt}</span>
        ) : null}
      </div>
      <dl className="grid grid-cols-[7rem_1fr] gap-x-3 gap-y-1.5 rounded-lg border border-slate-200 p-3 text-xs dark:border-slate-800">
        <dt className="text-slate-400">检测方式</dt>
        <dd>{status?.checkMethod || "—"}</dd>
        <dt className="text-slate-400">响应时间</dt>
        <dd>{status?.responseTimeMs ? `${status.responseTimeMs} ms` : "—"}</dd>
        <dt className="text-slate-400">连续失败</dt>
        <dd>{status?.consecutiveFailures ?? 0}</dd>
        <dt className="text-slate-400">最近在线</dt>
        <dd>{status?.lastOnlineAt || "—"}</dd>
        <dt className="text-slate-400">最近离线</dt>
        <dd>{status?.lastOfflineAt || "—"}</dd>
      </dl>
      <div className="flex flex-wrap items-end gap-2 rounded-lg border border-slate-200 p-3 dark:border-slate-800">
        <label className="text-xs text-slate-500">
          在线状态
          <select
            className="mt-1 block rounded-md border border-slate-300 bg-white px-2 py-1 text-sm dark:border-slate-700 dark:bg-slate-900"
            value={online}
            onChange={(e) => setOnline(e.target.value)}
          >
            <option value="online">在线</option>
            <option value="offline">离线</option>
            <option value="unknown">未知</option>
          </select>
        </label>
        <label className="text-xs text-slate-500">
          活跃度
          <select
            className="mt-1 block rounded-md border border-slate-300 bg-white px-2 py-1 text-sm dark:border-slate-700 dark:bg-slate-900"
            value={activity}
            onChange={(e) => setActivity(e.target.value)}
          >
            <option value="high">高</option>
            <option value="medium">中</option>
            <option value="low">低</option>
            <option value="unknown">未知</option>
          </select>
        </label>
        <label className="text-xs text-slate-500">
          活跃分
          <input
            type="number"
            min={0}
            max={100}
            className="mt-1 block w-24 rounded-md border border-slate-300 bg-white px-2 py-1 text-sm dark:border-slate-700 dark:bg-slate-900"
            value={score}
            onChange={(e) => setScore(Number(e.target.value))}
          />
        </label>
        <button
          type="button"
          disabled={saving}
          onClick={() => void save()}
          className="rounded-md bg-emerald-600 px-3 py-1.5 text-sm text-white hover:bg-emerald-500 disabled:opacity-50"
        >
          {saving ? "保存中…" : "保存状态"}
        </button>
      </div>
    </section>
  );
}
