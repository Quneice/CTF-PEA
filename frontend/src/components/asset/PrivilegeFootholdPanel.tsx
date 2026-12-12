import type { AssetFoothold, AssetPrivilege } from "@/lib/types";
import { formatDate } from "@/lib/formatters";

function evidenceText(evidence?: Record<string, unknown>): string {
  const text = evidence?.text;
  return typeof text === "string" ? text.trim() : "";
}

// 已获权限 / 权限维持:账号、级别、利用方式、时间与证据。资产详情与 360 共用,
// 让「拿到过什么权限、是怎么拿到的」不用再翻任务日志。
export default function PrivilegeFootholdPanel({
  privileges,
  footholds,
}: {
  privileges: AssetPrivilege[];
  footholds: AssetFoothold[];
}) {
  return (
    <section className="space-y-4 text-sm">
      <div>
        <h3 className="mb-2 text-xs font-semibold text-slate-500">已获权限</h3>
        {privileges.length === 0 ? (
          <p className="text-xs text-slate-400">暂无权限</p>
        ) : (
          <ul className="divide-y divide-slate-100 rounded-lg border border-slate-200 dark:divide-slate-800 dark:border-slate-800">
            {privileges.map((p) => {
              const proof = evidenceText(p.evidence);
              return (
                <li key={p.id} className="space-y-1 px-3 py-2 text-xs">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-mono font-medium">{p.account || "—"}</span>
                    <span className="rounded bg-amber-100 px-1.5 py-0.5 text-[10px] text-amber-700 dark:bg-amber-900/50 dark:text-amber-300">
                      {p.privilegeLevel}
                    </span>
                    <span className="min-w-0 text-slate-500 dark:text-slate-400">
                      利用方式:{p.accessMethod || p.targetScope || "—"}
                    </span>
                    <span className="ml-auto shrink-0 text-slate-400">{p.status}</span>
                  </div>
                  {p.obtainedAt && (
                    <p className="text-[10px] text-slate-400">获取时间 {formatDate(p.obtainedAt)}</p>
                  )}
                  {p.notes && (
                    <p className="whitespace-pre-wrap break-words text-[11px] leading-relaxed text-slate-600 dark:text-slate-300">
                      {p.notes}
                    </p>
                  )}
                  {proof && (
                    <details className="text-[11px] text-slate-500 dark:text-slate-400">
                      <summary className="cursor-pointer select-none text-slate-400">证据</summary>
                      <pre className="mt-1 max-h-40 overflow-auto whitespace-pre-wrap break-all rounded bg-slate-50 p-2 text-[10px] dark:bg-slate-900">
                        {proof}
                      </pre>
                    </details>
                  )}
                </li>
              );
            })}
          </ul>
        )}
      </div>
      <div>
        <h3 className="mb-2 text-xs font-semibold text-slate-500">权限维持据点</h3>
        {footholds.length === 0 ? (
          <p className="text-xs text-slate-400">暂无据点</p>
        ) : (
          <ul className="divide-y divide-slate-100 rounded-lg border border-slate-200 dark:divide-slate-800 dark:border-slate-800">
            {footholds.map((f) => (
              <li key={f.id} className="space-y-1 px-3 py-2 text-xs">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="rounded bg-rose-100 px-1.5 py-0.5 text-[10px] text-rose-700 dark:bg-rose-900/50 dark:text-rose-300">
                    {f.mechanism}
                  </span>
                  <span className="font-mono">{f.name || f.location || "—"}</span>
                  <span className="ml-auto shrink-0 text-slate-400">{f.status}</span>
                </div>
                {f.installedAt && (
                  <p className="text-[10px] text-slate-400">安装时间 {formatDate(f.installedAt)}</p>
                )}
                {f.notes && (
                  <p className="whitespace-pre-wrap break-words text-[11px] leading-relaxed text-slate-600 dark:text-slate-300">
                    {f.notes}
                  </p>
                )}
              </li>
            ))}
          </ul>
        )}
      </div>
    </section>
  );
}
