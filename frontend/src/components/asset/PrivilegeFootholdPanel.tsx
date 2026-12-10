import type { AssetFoothold, AssetPrivilege } from "@/lib/types";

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
            {privileges.map((p) => (
              <li key={p.id} className="flex flex-wrap items-center gap-2 px-3 py-1.5 text-xs">
                <span className="font-mono">{p.account || "—"}</span>
                <span className="rounded bg-amber-100 px-1.5 py-0.5 text-[10px] text-amber-700 dark:bg-amber-900/50 dark:text-amber-300">
                  {p.privilegeLevel}
                </span>
                <span className="text-slate-400">{p.accessMethod || p.targetScope}</span>
                <span className="ml-auto text-slate-400">{p.status}</span>
              </li>
            ))}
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
              <li key={f.id} className="flex flex-wrap items-center gap-2 px-3 py-1.5 text-xs">
                <span className="rounded bg-rose-100 px-1.5 py-0.5 text-[10px] text-rose-700 dark:bg-rose-900/50 dark:text-rose-300">
                  {f.mechanism}
                </span>
                <span className="font-mono">{f.name || f.location || "—"}</span>
                <span className="ml-auto text-slate-400">{f.status}</span>
              </li>
            ))}
          </ul>
        )}
      </div>
    </section>
  );
}
