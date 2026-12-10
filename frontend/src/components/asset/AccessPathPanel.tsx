import type { AccessPath } from "@/lib/types";

const STATUS_CLS: Record<string, string> = {
  available: "bg-emerald-100 text-emerald-700 dark:bg-emerald-900/50 dark:text-emerald-300",
  in_use: "bg-violet-100 text-violet-700 dark:bg-violet-900/50 dark:text-violet-300",
  testing: "bg-sky-100 text-sky-700 dark:bg-sky-900/50 dark:text-sky-300",
  failed: "bg-red-100 text-red-700 dark:bg-red-900/50 dark:text-red-300",
  closed: "bg-slate-100 text-slate-500 dark:bg-slate-800 dark:text-slate-400",
};

export default function AccessPathPanel({ paths }: { paths: AccessPath[] }) {
  if (paths.length === 0) return <p className="text-xs text-slate-400">暂无访问路径</p>;
  return (
    <ul className="space-y-2 text-sm">
      {paths.map((p) => (
        <li key={p.id} className="rounded-lg border border-slate-200 p-2 dark:border-slate-800">
          <div className="flex flex-wrap items-center gap-2">
            <span className={`rounded px-1.5 py-0.5 text-[10px] ${STATUS_CLS[p.status] ?? STATUS_CLS.closed}`}>{p.status}</span>
            <span className="font-medium">{p.name}</span>
            <span className="text-xs text-slate-400">{p.pathType}</span>
            <span className="ml-auto text-[10px] text-slate-400">
              成功 {p.successCount} / 失败 {p.failureCount}
            </span>
          </div>
          <p className="mt-1 text-xs text-slate-500">
            {p.entryAssetId ? `入口 #${p.entryAssetId}` : "外部入口"} → {p.targetAssetId ? `目标 #${p.targetAssetId}` : "目标未知"}
            {p.availability ? ` · ${p.availability}` : ""}
            {p.failureReason ? ` · ${p.failureReason}` : ""}
          </p>
        </li>
      ))}
    </ul>
  );
}
