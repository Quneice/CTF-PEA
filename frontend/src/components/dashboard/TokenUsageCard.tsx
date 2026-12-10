import { useMemo, useState } from 'react';
import { Coins } from 'lucide-react';
import { Bar, BarChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import { formatTokens } from '@/lib/formatters';
import {
  toDailyChartData,
  toProfileTotals,
  useDashboardStore,
} from '@/stores/useDashboardStore';

const WINDOWS = [7, 30, 90, 180, 365] as const;

// token 消耗图(Task 24 吸收上游 dashboard token 视图,recharts BarChart):
// 数据源 GET /api/tokens/usage?days=365(llm_usage 计量账本),窗口(7/30/90/180/365)
// 在本地切片(上游同款);堆叠 input/output/cacheRead 三段,Y 轴 k/M 缩写。
export default function TokenUsageCard() {
  const usage = useDashboardStore((s) => s.usage);
  const [days, setDays] = useState<(typeof WINDOWS)[number]>(30);

  const chartData = useMemo(() => toDailyChartData(usage?.daily ?? [], days), [usage, days]);
  const totals = useMemo(() => toProfileTotals(usage?.byProfile ?? []), [usage]);
  const grand = totals.reduce((sum, t) => sum + t.total, 0);

  return (
    <section className="rounded-xl border border-slate-200 bg-white p-4 dark:border-slate-800 dark:bg-slate-900">
      <div className="mb-3 flex flex-wrap items-center gap-2">
        <Coins className="size-3.5 text-slate-500 dark:text-slate-400" />
        <h2 className="text-xs font-semibold text-slate-800 dark:text-slate-100">Token 消耗</h2>
        <span className="text-xs text-slate-400 dark:text-slate-500">近 {days} 天合计 {formatTokens(grand)}</span>
        <div className="ml-auto flex gap-0.5 rounded-md border border-slate-200 bg-slate-50 p-0.5 dark:border-slate-700 dark:bg-slate-800">
          {WINDOWS.map((w) => (
            <button
              key={w}
              type="button"
              onClick={() => setDays(w)}
              className={`rounded px-2 py-0.5 text-xs transition-colors ${
                days === w
                  ? 'bg-white text-slate-800 shadow-sm dark:bg-slate-900 dark:text-slate-100'
                  : 'text-slate-500 hover:text-slate-700 dark:text-slate-400 dark:hover:text-slate-200'
              }`}
            >
              {w}天
            </button>
          ))}
        </div>
      </div>

      {chartData.length === 0 ? (
        <div className="flex h-[180px] items-center justify-center rounded-lg border border-dashed border-slate-200 text-xs text-slate-500 dark:border-slate-800 dark:text-slate-400">
          暂无 token 消耗记录
        </div>
      ) : (
        <div className="h-[200px] w-full">
          <ResponsiveContainer width="100%" height="100%">
            <BarChart data={chartData} margin={{ top: 4, right: 4, bottom: 0, left: 0 }} maxBarSize={40}>
              <CartesianGrid vertical={false} stroke="#e2e8f0" className="dark:opacity-20" />
              <XAxis
                dataKey="date"
                tickLine={false}
                axisLine={false}
                tick={{ fontSize: 10, fill: '#94a3b8' }}
                tickMargin={6}
                interval="preserveStartEnd"
              />
              <YAxis
                tickFormatter={(v: number) => formatTokens(v)}
                tickLine={false}
                axisLine={false}
                tick={{ fontSize: 10, fill: '#94a3b8' }}
                width={44}
              />
              <Tooltip
                cursor={false}
                contentStyle={{
                  background: '#0f172a',
                  border: 'none',
                  borderRadius: 8,
                  fontSize: 12,
                  color: '#e2e8f0',
                }}
                formatter={(value: unknown, name: unknown) => [
                  formatTokens(Number(value)),
                  String(name) === 'input' ? '输入' : String(name) === 'output' ? '输出' : '缓存读',
                ] as [string, string]}
              />
              <Bar dataKey="input" stackId="t" fill="#059669" />
              <Bar dataKey="output" stackId="t" fill="#34d399" />
              <Bar dataKey="cacheRead" stackId="t" fill="#94a3b8" radius={[3, 3, 0, 0]} />
            </BarChart>
          </ResponsiveContainer>
        </div>
      )}

      {totals.length > 0 && (
        <div className="mt-3 flex flex-wrap gap-x-4 gap-y-1 border-t border-slate-100 pt-2.5 text-xs text-slate-500 dark:border-slate-800 dark:text-slate-400">
          {totals.slice(0, 5).map((t) => (
            <span key={t.profileName}>
              {t.profileName}:{formatTokens(t.total)}
            </span>
          ))}
        </div>
      )}
    </section>
  );
}
