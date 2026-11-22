import { useEffect } from 'react';
import { BarChart3, Terminal } from 'lucide-react';
import CodeBlock from '@/components/common/CodeBlock';
import DebouncedSearch from '@/components/common/DebouncedSearch';
import Drawer from '@/components/common/Drawer';
import EmptyState from '@/components/common/EmptyState';
import Modal from '@/components/common/Modal';
import Pagination from '@/components/common/Pagination';
import Select from '@/components/common/Select';
import {
  COMMAND_PAGE_SIZES,
  toolInput,
  truncateFirstLine,
  useCommandsStore,
} from '@/stores/useCommandsStore';
import { formatDate } from '@/lib/formatters';
import type { CommandRecord } from '@/lib/types';

// 工具执行记录页(全局,不限工具)。对照上游 web/src/app/(main)/function/commands/page.tsx
// (6997a46):搜索(工具名/输入)+ 任务(#exploration id)筛选 + 分页 + 工具调用统计弹窗 +
// 行详情抽屉(输入/输出上下分栏)。统计跟随筛选描述同一批记录但不分页。

const PAGE_SIZE_OPTIONS = COMMAND_PAGE_SIZES.map((n) => ({ value: String(n), label: `${n} 条/页` }));

function StatusPill({ isError }: { isError: boolean }) {
  return isError ? (
    <span className="rounded-full bg-red-500/10 px-2 py-0.5 text-xs text-red-600 dark:text-red-400">错误</span>
  ) : (
    <span className="rounded-full bg-emerald-500/10 px-2 py-0.5 text-xs text-emerald-600 dark:text-emerald-400">成功</span>
  );
}

export default function CommandsPage() {
  const {
    items,
    total,
    page,
    pageSize,
    query,
    taskFilter,
    loading,
    error,
    stats,
    statsLoading,
    statsOpen,
    selected,
  } = useCommandsStore();
  const { load, loadStats, setStatsOpen, setQuery, search, setTaskFilter, setPage, setPageSize, select } =
    useCommandsStore();

  useEffect(() => {
    void load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (statsOpen) void loadStats();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [statsOpen]);

  const totalPages = Math.max(1, Math.ceil(total / pageSize));
  const statsTotal = stats.reduce((n, s) => n + s.total, 0);
  const statsErrors = stats.reduce((n, s) => n + s.errors, 0);
  const statsMax = stats.reduce((n, s) => Math.max(n, s.total), 0);

  return (
    <div className="mx-auto flex w-full max-w-7xl flex-col gap-4 p-4 sm:p-6">
      {/* 标题行 */}
      <div className="flex items-center justify-between gap-4">
        <div className="flex items-center gap-2">
          <Terminal className="h-5 w-5 text-slate-500 dark:text-slate-400" />
          <h1 className="text-lg font-semibold">命令记录</h1>
          <span className="rounded-full bg-slate-100 px-2 py-0.5 text-xs text-slate-600 dark:bg-slate-800 dark:text-slate-300">
            {total}
          </span>
        </div>
        <button
          type="button"
          onClick={() => setStatsOpen(true)}
          className="flex items-center gap-1.5 rounded-md border border-slate-300 px-3 py-1.5 text-sm text-slate-600 hover:bg-slate-100 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800"
        >
          <BarChart3 className="h-4 w-4" />
          工具统计
        </button>
      </div>

      {/* 筛选条 */}
      <div className="flex flex-wrap items-center gap-2">
        <div className="w-64">
          <DebouncedSearch
            value={query}
            onChange={setQuery}
            onSearch={(v) => void search(v)}
            placeholder="搜索工具名或命令内容…"
          />
        </div>
        <input
          type="text"
          className="input w-32"
          value={taskFilter}
          placeholder="任务 #id"
          onChange={(e) => void setTaskFilter(e.target.value.replace(/\D/g, ''))}
        />
        <div className="w-28">
          <Select value={String(pageSize)} onChange={(v) => void setPageSize(Number(v))} options={PAGE_SIZE_OPTIONS} />
        </div>
      </div>

      {error && (
        <div className="rounded-md border border-red-300 bg-red-50 px-3 py-2 text-sm text-red-600 dark:border-red-800 dark:bg-red-950/40 dark:text-red-400">
          {error}
        </div>
      )}

      {/* 表格 */}
      <div className="overflow-x-auto rounded-xl border border-slate-200 dark:border-slate-800">
        <table className="w-full text-sm">
          <thead>
            <tr className="border-b border-slate-200 text-left text-xs text-slate-500 dark:border-slate-800 dark:text-slate-400">
              <th className="px-4 py-2.5 font-medium">时间</th>
              <th className="px-4 py-2.5 font-medium">任务</th>
              <th className="hidden px-4 py-2.5 font-medium md:table-cell">Worker</th>
              <th className="px-4 py-2.5 font-medium">工具</th>
              <th className="px-4 py-2.5 font-medium">命令</th>
              <th className="px-4 py-2.5 font-medium">状态</th>
            </tr>
          </thead>
          <tbody>
            {loading && items.length === 0 ? (
              <tr>
                <td colSpan={6} className="px-4 py-12 text-center text-sm text-slate-400 dark:text-slate-500">
                  加载中…
                </td>
              </tr>
            ) : items.length === 0 ? (
              <tr>
                <td colSpan={6} className="px-4 py-6">
                  <EmptyState icon={Terminal} title="暂无命令记录" hint="任务执行任何工具后,这里会出现配对记录。" />
                </td>
              </tr>
            ) : (
              items.map((cmd) => (
                <tr
                  key={cmd.id}
                  onClick={() => select(cmd)}
                  className={`cursor-pointer border-b border-slate-100 last:border-0 hover:bg-slate-50 dark:border-slate-800/60 dark:hover:bg-slate-800/50 ${
                    selected?.id === cmd.id ? 'bg-emerald-500/5' : ''
                  }`}
                >
                  <td className="whitespace-nowrap px-4 py-2.5 text-xs text-slate-500 dark:text-slate-400">
                    {formatDate(cmd.createdAt)}
                  </td>
                  <td className="px-4 py-2.5 font-mono text-xs text-slate-500 dark:text-slate-400">
                    #{cmd.explorationId}
                  </td>
                  <td className="hidden px-4 py-2.5 md:table-cell">
                    <span className="rounded-full border border-slate-200 px-2 py-0.5 font-mono text-xs text-slate-500 dark:border-slate-700 dark:text-slate-400">
                      {cmd.worker || '-'}
                    </span>
                  </td>
                  <td className="px-4 py-2.5">
                    <span className="rounded-full bg-slate-100 px-2 py-0.5 font-mono text-xs text-slate-600 dark:bg-slate-800 dark:text-slate-300">
                      {cmd.tool || '-'}
                    </span>
                  </td>
                  <td className="max-w-0 px-4 py-2.5">
                    <code className="block truncate font-mono text-xs">{truncateFirstLine(toolInput(cmd.command))}</code>
                  </td>
                  <td className="px-4 py-2.5">
                    <StatusPill isError={cmd.isError} />
                  </td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>

      <Pagination page={page} totalPages={totalPages} total={total} onPage={(p) => void setPage(p)} />

      {/* 工具调用统计(与表格同一批记录:同筛选,不分页) */}
      <Modal open={statsOpen} onClose={() => setStatsOpen(false)} title="工具调用统计" width="28rem">
        <p className="text-xs text-slate-500 dark:text-slate-400">
          {taskFilter || query.trim() ? '统计范围:当前筛选命中的全部记录 · ' : '统计范围:全部记录 · '}
          {stats.length} 个工具 · 共 {statsTotal} 次
          {statsErrors > 0 && <span className="text-red-600 dark:text-red-400"> · 错误 {statsErrors}</span>}
        </p>
        {statsLoading && stats.length === 0 ? (
          <p className="py-10 text-center text-sm text-slate-400 dark:text-slate-500">统计加载中…</p>
        ) : stats.length === 0 ? (
          <p className="py-10 text-center text-sm text-slate-400 dark:text-slate-500">当前筛选暂无调用。</p>
        ) : (
          <div className="mt-3 max-h-96 space-y-1 overflow-auto pr-1">
            {stats.map((s) => (
              <div key={s.tool} className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-3 rounded-md p-2">
                <div className="min-w-0">
                  <div className="flex items-center gap-2">
                    <span className="truncate font-mono text-xs font-medium">{s.tool}</span>
                    {s.errors > 0 && (
                      <span className="text-xs text-red-600 tabular-nums dark:text-red-400">错 {s.errors}</span>
                    )}
                  </div>
                  <div className="mt-1.5 h-1.5 overflow-hidden rounded-full bg-slate-100 dark:bg-slate-800">
                    <div
                      className="h-full rounded-full bg-emerald-500"
                      style={{ width: `${statsMax > 0 ? (s.total / statsMax) * 100 : 0}%` }}
                    />
                  </div>
                </div>
                <div className="text-right">
                  <div className="text-xs font-semibold tabular-nums">{s.total}</div>
                  <div className="text-xs text-slate-400 tabular-nums dark:text-slate-500">
                    {statsTotal > 0 ? ((s.total / statsTotal) * 100).toFixed(1) : '0.0'}%
                  </div>
                </div>
              </div>
            ))}
          </div>
        )}
      </Modal>

      {/* 行详情抽屉:输入/输出上下两段 */}
      <Drawer open={selected !== null} onClose={() => select(null)} title="执行详情" width="42rem">
        {selected && <CommandDetail record={selected} />}
      </Drawer>
    </div>
  );
}

function CommandDetail({ record }: { record: CommandRecord }) {
  const prettyInput = toolInput(record.command);
  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center gap-2">
        <span className="rounded-full border border-slate-200 px-2 py-0.5 font-mono text-xs text-slate-500 dark:border-slate-700 dark:text-slate-400">
          #{record.explorationId}
        </span>
        <span className="rounded-full border border-slate-200 px-2 py-0.5 font-mono text-xs text-slate-500 dark:border-slate-700 dark:text-slate-400">
          {record.worker || '-'}
        </span>
        <span className="rounded-full bg-slate-100 px-2 py-0.5 font-mono text-xs text-slate-600 dark:bg-slate-800 dark:text-slate-300">
          {record.tool || '-'}
        </span>
        <StatusPill isError={record.isError} />
        <span className="text-xs text-slate-400 dark:text-slate-500">{formatDate(record.createdAt)}</span>
      </div>

      <section className="flex min-w-0 flex-col gap-1.5">
        <h3 className="text-xs font-medium text-slate-500 dark:text-slate-400">工具输入</h3>
        <CodeBlock code={prettyInput} language="json" maxHeight="18rem" />
      </section>

      <section className="flex min-w-0 flex-col gap-1.5">
        <h3 className="text-xs font-medium text-slate-500 dark:text-slate-400">工具输出</h3>
        <CodeBlock code={record.output || '(无输出)'} language="text" maxHeight="18rem" />
      </section>
    </div>
  );
}
