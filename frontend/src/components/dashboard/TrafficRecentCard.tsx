import { Link } from 'react-router-dom';
import { Activity } from 'lucide-react';
import { useDashboardStore } from '@/stores/useDashboardStore';
import GradientEdge from './GradientEdge';

function statusColor(status: number): string {
  if (status >= 500) return 'text-red-500';
  if (status >= 400) return 'text-amber-500';
  if (status >= 300) return 'text-sky-500';
  return 'text-emerald-500';
}

// 流量近况卡(Task 24 吸收上游 dashboard 流量状态码区):
// GET /api/traffic?page=0&size=50(15s 组,上游同页大小)→ 状态码分布 + 最近 8 条请求。
export default function TrafficRecentCard() {
  const rows = useDashboardStore((s) => s.trafficRecent);
  const codeBuckets = new Map<number, number>();
  for (const r of rows) {
    const bucket = Math.floor(r.status / 100) * 100;
    codeBuckets.set(bucket, (codeBuckets.get(bucket) ?? 0) + 1);
  }
  const codes = [...codeBuckets.entries()].sort(([a], [b]) => a - b);
  const maxCode = Math.max(1, ...codes.map(([, n]) => n));
  const pathOf = (url: string) => {
    const m = url.match(/^https?:\/\/[^/]+(\/.*)?$/);
    return m?.[1] || '/';
  };

  return (
    <section className="rounded-xl border border-slate-200 bg-white p-4 dark:border-slate-800 dark:bg-slate-900">
      <GradientEdge className="from-indigo-500 to-sky-600" />
      <div className="mb-3 flex items-center gap-1.5">
        <Activity className="size-3.5 text-slate-500 dark:text-slate-400" />
        <h2 className="text-xs font-semibold text-slate-800 dark:text-slate-100">流量近况</h2>
        <Link to="/traffic" className="ml-auto text-xs text-emerald-600 hover:underline dark:text-emerald-400">
          查看全部 →
        </Link>
      </div>
      {rows.length === 0 ? (
        <p className="py-6 text-center text-xs text-slate-500 dark:text-slate-400">
          暂无流量记录。开启流量捕获后这里会实时更新。
        </p>
      ) : (
        <div className="space-y-2.5">
          <div className="flex items-end gap-2" style={{ height: 48 }}>
            {codes.map(([code, n]) => (
              <div key={code} className="flex flex-1 flex-col items-center gap-1">
                <span className="text-xs tabular-nums text-slate-500 dark:text-slate-400">{n}</span>
                <div
                  className="w-full rounded-sm bg-emerald-500/70"
                  style={{ height: Math.max(4, (n / maxCode) * 32) }}
                />
                <span className={`font-mono text-xs ${statusColor(code)}`}>{code}x</span>
              </div>
            ))}
          </div>
          <div className="border-t border-slate-100 pt-2 dark:border-slate-800">
            <ul className="space-y-1">
              {rows.slice(0, 8).map((r) => (
                <li key={r.id} className="flex items-center gap-1.5 text-xs">
                  <span
                    className={`shrink-0 rounded border px-1 py-0 font-mono ${
                      r.method === 'GET'
                        ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-500'
                        : 'border-sky-500/30 bg-sky-500/10 text-sky-500'
                    }`}
                  >
                    {r.method}
                  </span>
                  <span className="min-w-0 flex-1 truncate text-slate-500 dark:text-slate-400">
                    {r.host}
                    {pathOf(r.url).slice(0, 30)}
                  </span>
                  <span className={`shrink-0 font-mono ${statusColor(r.status)}`}>{r.status}</span>
                </li>
              ))}
            </ul>
          </div>
        </div>
      )}
    </section>
  );
}
