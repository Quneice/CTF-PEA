import { AlertTriangle, Compass, Loader2, RotateCw } from 'lucide-react';
import EmptyState from '@/components/common/EmptyState';
import ResizableTable from '@/components/common/ResizableTable';
import { formatDate } from '@/lib/formatters';
import { isRerunnable, useTaskOverviewStore } from '@/stores/useTaskOverviewStore';

// 意图表(语义对照 up:overview-tab 的 work set + blocked intents 卡):
// 全任务意图列表 + 状态;blocked/exhausted/stopped 可单条重跑,blocked 批量一键重跑。
// 重跑端点与 sessions tab 的意图控制不同:POST /api/tasks/{id}/intents/{iid}/rerun 与
// POST /api/tasks/{id}/intents/rerun-blocked(server 把意图置回 open,worker 重新认领从头再跑;
// 已写回图谱的产出保留;任务若终态/暂停会自动复活)。继承意图只读(server 拒绝变更)。

const STATE_META: Record<string, { label: string; cls: string }> = {
  open: { label: '待领取', cls: 'bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-300' },
  running: { label: '执行中', cls: 'bg-blue-500/10 text-blue-600 dark:text-blue-400' },
  paused: { label: '已暂停', cls: 'bg-amber-500/10 text-amber-600 dark:text-amber-400' },
  done: { label: '完成', cls: 'bg-emerald-500/10 text-emerald-600 dark:text-emerald-400' },
  stopped: { label: '已停止', cls: 'bg-amber-500/10 text-amber-600 dark:text-amber-400' },
  blocked: { label: '出错', cls: 'bg-red-500/10 text-red-600 dark:text-red-400' },
  exhausted: { label: '步数耗尽', cls: 'bg-violet-500/10 text-violet-600 dark:text-violet-400' },
  deleted: { label: '已删除', cls: 'bg-slate-100 text-slate-400 dark:bg-slate-800 dark:text-slate-500' },
};

function StateChip({ state }: { state: string }) {
  const meta = STATE_META[state] ?? { label: state || '未知', cls: STATE_META.open.cls };
  return <span className={`shrink-0 rounded-full px-2 py-0.5 text-xs ${meta.cls}`}>{meta.label}</span>;
}

/** payload 是 JSON 时取 summary,非 JSON 原样,空则回退意图号(与会话树同语义)。 */
function intentLabel(payload: string, id: string): string {
  const raw = payload.trim();
  if (!raw) return `意图 #${id}`;
  try {
    const p = JSON.parse(raw) as { summary?: unknown };
    if (p && typeof p.summary === 'string' && p.summary.trim()) return p.summary;
  } catch {
    return raw;
  }
  return `意图 #${id}`;
}

interface IntentTableProps {
  taskId: string;
}

export default function IntentTable({ taskId }: IntentTableProps) {
  const intents = useTaskOverviewStore((s) => s.intents);
  const rerunningId = useTaskOverviewStore((s) => s.rerunningId);
  const error = useTaskOverviewStore((s) => s.error);
  const rerunIntent = useTaskOverviewStore((s) => s.rerunIntent);
  const rerunBlocked = useTaskOverviewStore((s) => s.rerunBlocked);

  const blockedCount = intents.filter((i) => i.state === 'blocked' && !i.inherited).length;
  const batchRunning = rerunningId === '__all__';

  const runOne = (id: string) => {
    void rerunIntent(taskId, id);
  };

  if (intents.length === 0) {
    return (
      <div className="rounded-xl border border-slate-200 bg-white p-4 dark:border-slate-800 dark:bg-slate-900">
        <div className="mb-3 flex items-center gap-2 text-sm font-semibold">
          <Compass className="h-4 w-4 text-emerald-600 dark:text-emerald-400" />
          意图
        </div>
        <EmptyState icon={Compass} title="暂无探索意图" hint="发起对话后规划者会拆解出意图,worker 领取执行。" />
      </div>
    );
  }

  return (
    <div className="space-y-3 rounded-xl border border-slate-200 bg-white p-4 dark:border-slate-800 dark:bg-slate-900">
      <div className="flex flex-wrap items-center gap-2">
        <div className="flex items-center gap-2 text-sm font-semibold">
          <Compass className="h-4 w-4 text-emerald-600 dark:text-emerald-400" />
          意图
          <span className="text-xs font-normal text-slate-400 dark:text-slate-500">共 {intents.length} 条</span>
        </div>
        {blockedCount > 0 && (
          <div className="ml-auto flex items-center gap-2">
            <span className="flex items-center gap-1 text-xs text-red-500">
              <AlertTriangle className="h-3.5 w-3.5" />
              {blockedCount} 条出错
            </span>
            <button
              type="button"
              onClick={() => void rerunBlocked(taskId)}
              disabled={rerunningId != null}
              className="flex items-center gap-1 rounded-md border border-red-300 px-2.5 py-1 text-xs text-red-600 hover:bg-red-50 disabled:opacity-50 dark:border-red-500/40 dark:text-red-400 dark:hover:bg-red-500/10"
            >
              <RotateCw className={`h-3 w-3 ${batchRunning ? 'animate-spin' : ''}`} />
              重跑全部出错
            </button>
          </div>
        )}
      </div>

      {error && <p className="text-xs text-red-500">{error}</p>}

      <div className="max-h-96 overflow-y-auto pr-1">
        <ResizableTable tableId="task-intents" className="w-full text-sm">
          <thead className="sticky top-0 bg-white dark:bg-slate-900">
            <tr className="border-b border-slate-200 text-left text-xs text-slate-400 dark:border-slate-700 dark:text-slate-500">
              <th className="py-1.5 pr-3 font-medium">状态</th>
              <th className="py-1.5 pr-3 font-medium">内容</th>
              <th className="py-1.5 pr-3 font-medium">时间</th>
              <th className="py-1.5 text-right font-medium">操作</th>
            </tr>
          </thead>
          <tbody>
            {intents.map((i) => {
              const rerunnable = isRerunnable(i.state) && !i.inherited;
              const busy = rerunningId === i.id;
              return (
                <tr key={i.id} className="border-b border-slate-100 last:border-0 dark:border-slate-800">
                  <td className="py-1.5 pr-3">
                    <StateChip state={i.state} />
                  </td>
                  <td className="max-w-[24rem] py-1.5 pr-3">
                    <span className="block truncate" title={intentLabel(i.payload, i.id)}>
                      {intentLabel(i.payload, i.id)}
                    </span>
                    {i.inherited && (
                      <span className="text-xs text-slate-400 dark:text-slate-500">继承自来源任务</span>
                    )}
                  </td>
                  <td className="whitespace-nowrap py-1.5 pr-3 text-xs text-slate-400 dark:text-slate-500">
                    {formatDate(i.ts)}
                  </td>
                  <td className="py-1.5 text-right">
                    {rerunnable ? (
                      <button
                        type="button"
                        onClick={() => runOne(i.id)}
                        disabled={rerunningId != null}
                        title="置回待领取,worker 重新执行(已有产出保留)"
                        className="inline-flex items-center gap-1 rounded-md px-2 py-1 text-xs text-emerald-600 hover:bg-emerald-500/10 disabled:opacity-50 dark:text-emerald-400"
                      >
                        {busy ? <Loader2 className="h-3 w-3 animate-spin" /> : <RotateCw className="h-3 w-3" />}
                        重跑
                      </button>
                    ) : (
                      <span className="text-xs text-slate-300 dark:text-slate-600">—</span>
                    )}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </ResizableTable>
      </div>
    </div>
  );
}
