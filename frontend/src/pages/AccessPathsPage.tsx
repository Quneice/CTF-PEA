import { useEffect, useState } from "react";
import { RefreshCw } from "lucide-react";
import Asset360Drawer from "@/components/asset/Asset360Drawer";
import EmptyState from "@/components/common/EmptyState";
import ResizableTable from "@/components/common/ResizableTable";
import { useAccessPathsStore } from "@/stores/useAccessPathsStore";

const STATUS_OPTIONS = ["", "planned", "testing", "available", "in_use", "unstable", "failed", "expired", "closed"];

export default function AccessPathsPage() {
  const items = useAccessPathsStore((s) => s.items);
  const loading = useAccessPathsStore((s) => s.loading);
  const error = useAccessPathsStore((s) => s.error);
  const load = useAccessPathsStore((s) => s.load);
  const updateStatus = useAccessPathsStore((s) => s.updateStatus);
  const [status, setStatus] = useState("");
  const [assetId, setAssetId] = useState<number | null>(null);

  useEffect(() => {
    void load({ status: status || undefined, limit: 200 });
  }, [load, status]);

  return (
    <div className="flex h-full flex-col gap-3 p-4">
      <header className="flex flex-wrap items-center gap-2">
        <h1 className="text-lg font-semibold">访问路径</h1>
        <span className="text-xs text-slate-400">跨域 / 横向入口与可用性</span>
        <select
          aria-label="状态筛选"
          value={status}
          onChange={(e) => setStatus(e.target.value)}
          className="ml-auto rounded-md border border-slate-300 bg-white px-2 py-1 text-sm dark:border-slate-700 dark:bg-slate-900"
        >
          {STATUS_OPTIONS.map((s) => (
            <option key={s} value={s}>
              {s || "全部状态"}
            </option>
          ))}
        </select>
        <button
          type="button"
          onClick={() => void load({ status: status || undefined, limit: 200 })}
          className="rounded-md border border-slate-300 p-1.5 text-slate-500 hover:bg-slate-100 dark:border-slate-700 dark:hover:bg-slate-800"
          title="刷新"
        >
          <RefreshCw className="h-4 w-4" />
        </button>
      </header>
      {error ? <p className="rounded-lg bg-red-50 px-3 py-2 text-sm text-red-600 dark:bg-red-950/40">{error}</p> : null}
      {loading && items.length === 0 ? (
        <div className="h-40 animate-pulse rounded-lg bg-slate-100 dark:bg-slate-800" aria-busy="true" />
      ) : items.length === 0 ? (
        <EmptyState title="暂无访问路径" hint="AI 或人工登记跨域/横向路径后会出现在这里。" />
      ) : (
        <div className="overflow-auto rounded-lg border border-slate-200 dark:border-slate-800">
          <ResizableTable tableId="access-paths" className="min-w-full text-sm">
            <thead className="bg-slate-50 text-left text-xs text-slate-500 dark:bg-slate-900">
              <tr>
                <th className="px-3 py-2">名称</th>
                <th className="px-3 py-2">类型</th>
                <th className="px-3 py-2">入口 → 目标</th>
                <th className="px-3 py-2">状态</th>
                <th className="px-3 py-2">可用性</th>
                <th className="px-3 py-2">成功/失败</th>
                <th className="px-3 py-2">操作</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
              {items.map((p) => (
                <tr key={p.id}>
                  <td className="px-3 py-2 font-medium">{p.name}</td>
                  <td className="px-3 py-2 text-xs text-slate-500">{p.pathType}</td>
                  <td className="px-3 py-2 text-xs">
                    <button
                      type="button"
                      className="text-emerald-600 hover:underline"
                      disabled={!p.entryAssetId}
                      onClick={() => p.entryAssetId && setAssetId(p.entryAssetId)}
                    >
                      {p.entryAssetId ? `#${p.entryAssetId}` : "外部"}
                    </button>
                    {" → "}
                    <button
                      type="button"
                      className="text-emerald-600 hover:underline"
                      disabled={!p.targetAssetId}
                      onClick={() => p.targetAssetId && setAssetId(p.targetAssetId)}
                    >
                      {p.targetAssetId ? `#${p.targetAssetId}` : "未知"}
                    </button>
                  </td>
                  <td className="px-3 py-2 text-xs">{p.status}</td>
                  <td className="px-3 py-2 text-xs">{p.availability}</td>
                  <td className="px-3 py-2 text-xs tabular-nums">
                    {p.successCount}/{p.failureCount}
                  </td>
                  <td className="px-3 py-2">
                    <select
                      aria-label={`更新 ${p.name} 状态`}
                      value={p.status}
                      onChange={(e) => void updateStatus(p.id, { status: e.target.value })}
                      className="rounded-md border border-slate-300 bg-white px-1.5 py-0.5 text-xs dark:border-slate-700 dark:bg-slate-900"
                    >
                      {STATUS_OPTIONS.filter(Boolean).map((s) => (
                        <option key={s} value={s}>
                          {s}
                        </option>
                      ))}
                    </select>
                  </td>
                </tr>
              ))}
            </tbody>
          </ResizableTable>
        </div>
      )}
      <Asset360Drawer assetId={assetId} open={assetId !== null} onClose={() => setAssetId(null)} />
    </div>
  );
}
