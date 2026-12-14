// components/notify/DeliveryList.tsx — 投递记录表(按渠道/状态筛选;失败项可手动重发)。
// 数据全走 useNotifyStore 的投递域(loadDeliveries/setDeliveriesQuery/retryDelivery);
// 状态语义(server db/notification.go):pending 待发 / sending 发送中 / sent 已发 /
// failed 失败(可重试)/ skipped 跳过(渠道停用等,不重试)。
import { useEffect } from 'react';
import { RefreshCw, RotateCcw, Send } from 'lucide-react';
import EmptyState from '@/components/common/EmptyState';
import Pagination from '@/components/common/Pagination';
import ResizableTable from '@/components/common/ResizableTable';
import Select from '@/components/common/Select';
import { formatDate } from '@/lib/formatters';
import type { Delivery } from '@/lib/types';
import { useNotifyStore } from '@/stores/useNotifyStore';

const PAGE_SIZE = 50;

const STATE_OPTIONS = [
  { value: '', label: '全部状态' },
  { value: 'pending', label: '待发' },
  { value: 'sending', label: '发送中' },
  { value: 'sent', label: '已发送' },
  { value: 'failed', label: '失败' },
  { value: 'skipped', label: '已跳过' },
];

const STATE_CLASS: Record<Delivery['state'], string> = {
  pending: 'bg-amber-100 text-amber-700 dark:bg-amber-500/15 dark:text-amber-400',
  sending: 'bg-sky-100 text-sky-700 dark:bg-sky-500/15 dark:text-sky-400',
  sent: 'bg-emerald-100 text-emerald-700 dark:bg-emerald-500/15 dark:text-emerald-400',
  failed: 'bg-red-100 text-red-700 dark:bg-red-500/15 dark:text-red-400',
  skipped: 'bg-slate-100 text-slate-500 dark:bg-slate-500/15 dark:text-slate-400',
};

const STATE_TEXT: Record<Delivery['state'], string> = {
  pending: '待发',
  sending: '发送中',
  sent: '已发送',
  failed: '失败',
  skipped: '已跳过',
};

const SEVERITY_CLASS: Record<string, string> = {
  low: 'bg-slate-100 text-slate-500 dark:bg-slate-500/15 dark:text-slate-400',
  medium: 'bg-amber-100 text-amber-700 dark:bg-amber-500/15 dark:text-amber-400',
  high: 'bg-orange-100 text-orange-700 dark:bg-orange-500/15 dark:text-orange-400',
  critical: 'bg-red-100 text-red-700 dark:bg-red-500/15 dark:text-red-400',
};

const SEVERITY_TEXT: Record<string, string> = { low: '低', medium: '中', high: '高', critical: '严重' };

export default function DeliveryList() {
  const channels = useNotifyStore((s) => s.channels);
  const deliveries = useNotifyStore((s) => s.deliveries);
  const total = useNotifyStore((s) => s.deliveriesTotal);
  const loading = useNotifyStore((s) => s.deliveriesLoading);
  const query = useNotifyStore((s) => s.deliveriesQuery);
  const retryingId = useNotifyStore((s) => s.retryingId);
  const loadDeliveries = useNotifyStore((s) => s.loadDeliveries);
  const setDeliveriesQuery = useNotifyStore((s) => s.setDeliveriesQuery);
  const retryDelivery = useNotifyStore((s) => s.retryDelivery);
  const error = useNotifyStore((s) => s.error);

  useEffect(() => {
    void loadDeliveries();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const totalPages = Math.max(1, Math.ceil(total / PAGE_SIZE));

  const handleRetry = (id: number) => {
    void retryDelivery(id);
  };

  return (
    <div className="flex flex-col gap-3">
      {/* 筛选条 */}
      <div className="flex flex-wrap items-center gap-2">
        <div className="w-44">
          <Select
            value={query.channelId != null ? String(query.channelId) : ''}
            placeholder="全部渠道"
            onChange={(v) => void setDeliveriesQuery({ channelId: v === '' ? null : Number(v), page: 1 })}
            options={channels.map((c) => ({ value: String(c.id), label: c.name }))}
          />
        </div>
        <div className="w-32">
          <Select value={query.state} onChange={(v) => void setDeliveriesQuery({ state: v, page: 1 })} options={STATE_OPTIONS} />
        </div>
        <button
          type="button"
          onClick={() => void loadDeliveries()}
          disabled={loading}
          className="flex items-center gap-1.5 rounded-md border border-slate-300 px-2.5 py-1.5 text-sm text-slate-600 hover:bg-slate-100 disabled:opacity-50 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800"
        >
          <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
          刷新
        </button>
        <span className="ml-auto text-xs text-slate-400 dark:text-slate-500">共 {total} 条</span>
      </div>

      {error && <p className="text-sm text-red-600 dark:text-red-400">{error}</p>}

      {/* 记录表 */}
      {deliveries.length === 0 ? (
        <EmptyState icon={Send} title={loading ? '加载中…' : '暂无投递记录'} hint="漏洞事件触发的推送会在这里留痕,失败项可手动重发。" />
      ) : (
        <div className="overflow-hidden rounded-xl border border-slate-200 dark:border-slate-800">
          <ResizableTable tableId="notify-deliveries" className="w-full text-sm">
            <thead>
              <tr className="border-b border-slate-200 bg-slate-50 text-left text-xs text-slate-500 dark:border-slate-800 dark:bg-slate-900 dark:text-slate-400">
                <th className="whitespace-nowrap px-3 py-2 font-medium">时间</th>
                <th className="px-3 py-2 font-medium">漏洞</th>
                <th className="whitespace-nowrap px-3 py-2 font-medium">渠道</th>
                <th className="whitespace-nowrap px-3 py-2 font-medium">状态</th>
                <th className="whitespace-nowrap px-3 py-2 font-medium">次数</th>
                <th className="px-3 py-2 font-medium">错误</th>
                <th className="px-3 py-2" />
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
              {deliveries.map((d) => (
                <tr key={d.id} className="align-top hover:bg-slate-50 dark:hover:bg-slate-800/50">
                  <td className="whitespace-nowrap px-3 py-2 text-xs text-slate-400 dark:text-slate-500">{formatDate(d.createdAt)}</td>
                  <td className="px-3 py-2">
                    <div className="flex items-center gap-2">
                      <span className={`shrink-0 rounded px-1.5 py-0.5 text-xs ${SEVERITY_CLASS[d.severity] ?? SEVERITY_CLASS.low}`}>
                        {SEVERITY_TEXT[d.severity] ?? d.severity}
                      </span>
                      <span className="min-w-0 [overflow-wrap:anywhere]" title={d.title}>
                        {d.title || '(无标题)'}
                      </span>
                      {d.eventKind === 'finding_status_changed' && (
                        <span className="shrink-0 rounded border border-slate-200 px-1.5 py-0.5 text-xs text-slate-400 dark:border-slate-700 dark:text-slate-500">
                          状态变更
                        </span>
                      )}
                    </div>
                  </td>
                  <td className="whitespace-nowrap px-3 py-2">
                    <span title={d.channelName}>{d.channelName || `#${d.channelId}`}</span>
                  </td>
                  <td className="whitespace-nowrap px-3 py-2">
                    <span className={`rounded px-1.5 py-0.5 text-xs ${STATE_CLASS[d.state]}`}>{STATE_TEXT[d.state]}</span>
                  </td>
                  <td className="whitespace-nowrap px-3 py-2 tabular-nums text-slate-500 dark:text-slate-400">{d.attempts}</td>
                  <td className="min-w-0 [overflow-wrap:anywhere] px-3 py-2 text-xs text-red-500 dark:text-red-400" title={d.lastError}>
                    {d.lastError || '—'}
                  </td>
                  <td className="whitespace-nowrap px-3 py-2 text-right">
                    {d.state === 'failed' && (
                      <button
                        type="button"
                        onClick={() => handleRetry(d.id)}
                        disabled={retryingId === d.id}
                        title="重新入队发送"
                        className="inline-flex items-center gap-1 rounded-md border border-slate-300 px-2 py-1 text-xs text-slate-600 hover:bg-slate-100 disabled:opacity-50 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800"
                      >
                        <RotateCcw className={`h-3 w-3 ${retryingId === d.id ? 'animate-spin' : ''}`} />
                        重发
                      </button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </ResizableTable>
        </div>
      )}

      <Pagination page={query.page} totalPages={totalPages} total={total} onPage={(p) => void setDeliveriesQuery({ page: p })} />
    </div>
  );
}
