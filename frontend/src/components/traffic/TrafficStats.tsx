// components/traffic/TrafficStats.tsx — 流量「统计」视图。
// 数据:GET /api/traffic/stats(与列表共用筛选/任务域,见 useTrafficStatsStore)。
// 口径:包数=HTTP 请求数;流量=请求+响应正文字节;端点=host+归一化路径模板;
// 持续时间=筛选范围内首末时间跨度;地址按抓包 host(裸 IP/域名)分组。
import { useEffect, useMemo, useState, type ReactNode } from "react";
import { Clock3, ListOrdered, Network, RefreshCw, Route } from "lucide-react";
import { formatBytes, formatDuration } from "../../lib/formatters";
import ResizableTable from "../common/ResizableTable";
import { useTrafficStore } from "../../stores/useTrafficStore";
import { useTrafficStatsStore } from "../../stores/useTrafficStatsStore";

// 协议分类色:daviz 校验通过的固定槽位(浅色/深色各自取值),
// 浅色橙(#f47230)对比度 2.88 由直标 + 图例兜底。
const PROTOCOL_TONE: Record<string, string> = {
  https: "bg-[#257de0] dark:bg-[#338ced]",
  http: "bg-[#f47230] dark:bg-[#e76624]",
};
const PROTOCOL_FALLBACK = "bg-slate-400 dark:bg-slate-500";
// 方法分布是排序后的量级比较,用单一蓝色,不引入第二分类色。
const BAR_TONE = "bg-[#257de0] dark:bg-[#338ced]";

type AddressSort = "bytes" | "requests" | "endpoints" | "lastTs";

const pad2 = (n: number) => String(n).padStart(2, "0");

/** Unix 秒 → 本地 `YYYY-MM-DD HH:mm:ss`(与 formatDate 的展示惯例一致)。 */
function formatUnix(ts: number): string {
  if (!ts) return "—";
  const d = new Date(ts * 1000);
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())} ${pad2(d.getHours())}:${pad2(
    d.getMinutes(),
  )}:${pad2(d.getSeconds())}`;
}

function shareText(part: number, total: number): string {
  if (total <= 0) return "0%";
  return `${((part / total) * 100).toFixed(1)}%`;
}

function StatCard({
  icon,
  label,
  value,
  hint,
}: {
  icon: ReactNode;
  label: string;
  value: string;
  hint: string;
}) {
  return (
    <div className="rounded-xl border border-slate-200 bg-white p-3 dark:border-slate-800 dark:bg-slate-900">
      <div className="flex items-center gap-1.5 text-xs text-slate-500 dark:text-slate-400">
        <span className="text-slate-400 dark:text-slate-500">{icon}</span>
        {label}
      </div>
      <p className="mt-1 text-xl font-semibold tabular-nums text-slate-900 dark:text-slate-100">{value}</p>
      <p className="mt-0.5 truncate text-[11px] text-slate-400 dark:text-slate-500" title={hint}>
        {hint}
      </p>
    </div>
  );
}

export default function TrafficStats() {
  const taskId = useTrafficStore((s) => s.taskId);
  const filters = useTrafficStore((s) => s.filters);
  const stats = useTrafficStatsStore((s) => s.stats);
  const loading = useTrafficStatsStore((s) => s.loading);
  const error = useTrafficStatsStore((s) => s.error);
  const load = useTrafficStatsStore((s) => s.load);

  const [sort, setSort] = useState<{ key: AddressSort; dir: "asc" | "desc" }>({ key: "bytes", dir: "desc" });

  // 对象身份在每次 setFilter 后都会变化,用序列化值做依赖避免重复请求。
  const filterKey = JSON.stringify(filters);
  useEffect(() => {
    void load(taskId, filters);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [taskId, filterKey, load]);

  const addresses = useMemo(() => {
    const rows = [...(stats?.addresses ?? [])];
    rows.sort((a, b) => {
      const d = a[sort.key] - b[sort.key];
      return sort.dir === "asc" ? d : -d;
    });
    return rows;
  }, [stats?.addresses, sort]);

  const setSortKey = (key: AddressSort) => {
    setSort((prev) => (prev.key === key ? { key, dir: prev.dir === "desc" ? "asc" : "desc" } : { key, dir: "desc" }));
  };

  if (!stats) {
    return (
      <div className="rounded-xl border border-slate-200 bg-white p-6 dark:border-slate-800 dark:bg-slate-900">
        {error ? (
          <p className="text-sm text-red-600 dark:text-red-400">{error}</p>
        ) : (
          <p className="flex items-center gap-2 text-sm text-slate-500 dark:text-slate-400">
            <RefreshCw className="size-4 animate-spin" />
            统计加载中…
          </p>
        )}
      </div>
    );
  }

  const protocolTotal = stats.protocols.reduce((n, p) => n + p.requests, 0);
  const maxMethod = Math.max(1, ...stats.methods.map((m) => m.requests));

  return (
    <div className="flex min-h-0 flex-col gap-3">
      <div className="flex flex-wrap items-center gap-3">
        <h3 className="text-sm font-semibold text-slate-800 dark:text-slate-100">流量统计</h3>
        <span className="text-xs text-slate-500 dark:text-slate-400">
          共 <span className="tabular-nums font-medium text-slate-700 dark:text-slate-200">{stats.count}</span> 条请求
        </span>
        <button
          type="button"
          onClick={() => void load(taskId, filters)}
          disabled={loading}
          className="ml-auto inline-flex items-center gap-1 rounded-md border border-slate-300 px-2.5 py-1.5 text-xs text-slate-600 hover:bg-slate-100 disabled:opacity-50 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800"
        >
          <RefreshCw className={`h-3.5 w-3.5 ${loading ? "animate-spin" : ""}`} />
          刷新
        </button>
      </div>

      {error && (
        <p className="rounded-md border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-600 dark:border-red-900 dark:bg-red-950 dark:text-red-400">
          {error}
        </p>
      )}

      {stats.count === 0 ? (
        <div className="rounded-xl border border-slate-200 bg-white p-10 text-center text-sm text-slate-400 dark:border-slate-800 dark:bg-slate-900 dark:text-slate-500">
          当前筛选下没有流量
        </div>
      ) : (
        <>
          <div className="grid grid-cols-2 gap-3 xl:grid-cols-4">
            <StatCard
              icon={<Clock3 className="size-3.5" />}
              label="持续时间"
              value={formatDuration(stats.durationSeconds * 1000)}
              hint={`${formatUnix(stats.firstTs)} → ${formatUnix(stats.lastTs)}`}
            />
            <StatCard
              icon={<Route className="size-3.5" />}
              label="端点数量"
              value={String(stats.endpoints)}
              hint={`${stats.hosts} 个目标地址`}
            />
            <StatCard
              icon={<ListOrdered className="size-3.5" />}
              label="包数（请求）"
              value={String(stats.count)}
              hint="每个 exchange 计 1 包"
            />
            <StatCard
              icon={<Network className="size-3.5" />}
              label="正文流量"
              value={formatBytes(stats.totalBytes)}
              hint={`请求 ${formatBytes(stats.reqBytes)} · 响应 ${formatBytes(stats.respBytes)}`}
            />
          </div>

          <div className="grid grid-cols-1 gap-3 xl:grid-cols-2">
            <section className="rounded-xl border border-slate-200 bg-white p-3 dark:border-slate-800 dark:bg-slate-900">
              <div className="mb-2 flex items-center justify-between">
                <h4 className="text-xs font-semibold text-slate-700 dark:text-slate-200">协议分布</h4>
                <span className="text-[11px] text-slate-400 dark:text-slate-500">按 URL scheme</span>
              </div>
              <div className="flex h-9 w-full gap-0.5 overflow-hidden rounded-md" role="img" aria-label="协议分布">
                {stats.protocols.map((p) => {
                  const share = protocolTotal > 0 ? p.requests / protocolTotal : 0;
                  return (
                    <div
                      key={p.name}
                      className={`flex items-center justify-center overflow-hidden text-[11px] font-medium text-white ${
                        PROTOCOL_TONE[p.name] ?? PROTOCOL_FALLBACK
                      }`}
                      style={{ width: `${share * 100}%` }}
                      title={`${p.name}: ${p.requests} 请求 · ${formatBytes(p.bytes)} · ${shareText(p.requests, protocolTotal)}`}
                    >
                      {share >= 0.18 && (
                        <span className="truncate px-1">
                          {p.name} {(share * 100).toFixed(0)}%
                        </span>
                      )}
                    </div>
                  );
                })}
              </div>
              <ul className="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-[11px] text-slate-500 dark:text-slate-400">
                {stats.protocols.map((p) => (
                  <li key={p.name} className="flex items-center gap-1.5">
                    <span className={`size-2 rounded-sm ${PROTOCOL_TONE[p.name] ?? PROTOCOL_FALLBACK}`} />
                    <span className="font-medium text-slate-600 dark:text-slate-300">{p.name}</span>
                    <span className="tabular-nums">
                      {p.requests} 请求 · {formatBytes(p.bytes)}
                    </span>
                  </li>
                ))}
              </ul>
            </section>

            <section className="rounded-xl border border-slate-200 bg-white p-3 dark:border-slate-800 dark:bg-slate-900">
              <div className="mb-2 flex items-center justify-between">
                <h4 className="text-xs font-semibold text-slate-700 dark:text-slate-200">方法分布</h4>
                <span className="text-[11px] text-slate-400 dark:text-slate-500">按请求数排序</span>
              </div>
              <div className="space-y-1.5">
                {stats.methods.map((m) => (
                  <div key={m.name} className="flex items-center gap-2" title={`${m.name}: ${m.requests} 请求`}>
                    <span className="w-14 shrink-0 font-mono text-[11px] text-slate-500 dark:text-slate-400">{m.name}</span>
                    <div className="h-2 flex-1 rounded-sm bg-slate-100 dark:bg-slate-800">
                      <div className={`h-2 rounded-r ${BAR_TONE}`} style={{ width: `${(m.requests / maxMethod) * 100}%` }} />
                    </div>
                    <span className="w-10 text-right text-[11px] tabular-nums text-slate-500 dark:text-slate-400">
                      {m.requests}
                    </span>
                  </div>
                ))}
                {stats.methods.length === 0 && (
                  <p className="py-4 text-center text-xs text-slate-400 dark:text-slate-500">—</p>
                )}
              </div>
            </section>
          </div>

          <section className="rounded-xl border border-slate-200 bg-white dark:border-slate-800 dark:bg-slate-900">
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 px-3 py-2 dark:border-slate-800">
              <h4 className="text-xs font-semibold text-slate-700 dark:text-slate-200">按目标地址</h4>
              <span className="text-[11px] text-slate-400 dark:text-slate-500">
                共 {stats.addressTotal} 个地址
                {stats.addresses.length < stats.addressTotal ? `，展示流量前 ${stats.addresses.length} 个` : ""}
              </span>
            </div>
            <div className="overflow-x-auto">
              <ResizableTable tableId="traffic-stats" className="w-full text-left text-sm">
                <thead className="bg-slate-50 text-xs text-slate-500 dark:bg-slate-900 dark:text-slate-400">
                  <tr>
                    <th className="px-3 py-1.5">目标地址（IP / Host）</th>
                    <th className="px-3 py-1.5 text-right">
                      <button type="button" onClick={() => setSortKey("bytes")} className="hover:text-slate-700 dark:hover:text-slate-200">
                        流量 {sort.key === "bytes" ? (sort.dir === "desc" ? "↓" : "↑") : "↕"}
                      </button>
                    </th>
                    <th className="px-3 py-1.5 text-right">
                      <button type="button" onClick={() => setSortKey("requests")} className="hover:text-slate-700 dark:hover:text-slate-200">
                        包数 {sort.key === "requests" ? (sort.dir === "desc" ? "↓" : "↑") : "↕"}
                      </button>
                    </th>
                    <th className="px-3 py-1.5 text-right">
                      <button type="button" onClick={() => setSortKey("endpoints")} className="hover:text-slate-700 dark:hover:text-slate-200">
                        端点 {sort.key === "endpoints" ? (sort.dir === "desc" ? "↓" : "↑") : "↕"}
                      </button>
                    </th>
                    <th className="px-3 py-1.5 text-right">占比</th>
                    <th className="px-3 py-1.5 text-right">
                      <button type="button" onClick={() => setSortKey("lastTs")} className="hover:text-slate-700 dark:hover:text-slate-200">
                        最近活动 {sort.key === "lastTs" ? (sort.dir === "desc" ? "↓" : "↑") : "↕"}
                      </button>
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {addresses.map((a) => (
                    <tr key={a.host} className="border-t border-slate-100 hover:bg-slate-50 dark:border-slate-800 dark:hover:bg-slate-800/60">
                      <td className="px-3 py-1 font-mono text-xs [overflow-wrap:anywhere]" title={a.host}>
                        {a.host || "—"}
                      </td>
                      <td className="px-3 py-1 text-right text-xs tabular-nums">{formatBytes(a.bytes)}</td>
                      <td className="px-3 py-1 text-right text-xs tabular-nums">{a.requests}</td>
                      <td className="px-3 py-1 text-right text-xs tabular-nums">{a.endpoints}</td>
                      <td className="px-3 py-1 text-right text-xs tabular-nums text-slate-500 dark:text-slate-400">
                        {shareText(a.bytes, stats.totalBytes)}
                      </td>
                      <td className="whitespace-nowrap px-3 py-1 text-right text-xs text-slate-500 dark:text-slate-400">
                        {formatUnix(a.lastTs)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </ResizableTable>
            </div>
          </section>
        </>
      )}
    </div>
  );
}
