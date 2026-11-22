import { useEffect, useState } from 'react';
import { CalendarClock, ChevronDown, ChevronRight, Pause, Play, Plus, Trash2, Zap } from 'lucide-react';
import ConfirmDialog from '@/components/common/ConfirmDialog';
import DebouncedSearch from '@/components/common/DebouncedSearch';
import EmptyState from '@/components/common/EmptyState';
import Pagination from '@/components/common/Pagination';
import Select from '@/components/common/Select';
import ScheduleFormPanel from '@/components/schedule/ScheduleFormPanel';
import { useSchedulesStore, type ScheduleDraft } from '@/stores/useSchedulesStore';
import { useToastStore } from '@/stores/useToastStore';
import {
  describePeriod,
  describeWindow,
  formatScheduleTime,
  historyActionLabel,
  nextWindowLabel,
  statusLabel,
  timezoneLabel,
} from '@/lib/scheduleDisplay';
import type { Schedule, ScheduleHistoryEntry } from '@/lib/types';

// 计划任务页。对照上游 web/src/app/(main)/function/schedules/page.tsx(6997a46):
// once(指定日期)/weekly(按周)时间窗规则(无 cron;表单字段以 server scheduleRequest 为准)、
// 北京/系统时区、绑定任务多选、创建后立即启动;行内 暂停/启用/立即运行/删除、
// 运行时间线(GET /schedules/{id} 懒加载)、下次窗口展示、批量立即运行/删除。
// 桌面版:检索+本地分页沿用上游;表单放右侧抽屉(components/schedule/ScheduleFormPanel)。

const PAGE_SIZE_OPTIONS = [10, 20, 50].map((n) => ({ value: String(n), label: `${n} 条/页` }));

const STATUS_CLASS: Record<string, string> = {
  waiting: 'bg-sky-500/10 text-sky-600 dark:text-sky-400',
  running: 'bg-emerald-500/10 text-emerald-600 dark:text-emerald-400',
  outside: 'bg-amber-500/10 text-amber-600 dark:text-amber-400',
  completed: 'bg-slate-500/10 text-slate-600 dark:text-slate-400',
  error: 'bg-red-500/10 text-red-600 dark:text-red-400',
  paused: 'bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-300',
};

function StatusPill({ schedule }: { schedule: Schedule }) {
  return (
    <span className={`rounded-full px-2 py-0.5 text-xs ${STATUS_CLASS[schedule.status] ?? STATUS_CLASS.completed}`}>
      {statusLabel(schedule)}
    </span>
  );
}

/** 时间线条目配色:失败红/恢复绿/窗口暂停琥珀/其余灰(上游 historyDotClass 语义)。 */
function historyDotClass(event: ScheduleHistoryEntry): string {
  if (!event.success) return 'bg-red-500';
  if (event.action === 'running' || event.action === 'resume') return 'bg-emerald-500';
  if (event.action === 'outside' || event.action === 'pause' || event.action === 'paused') return 'bg-amber-500';
  return 'bg-slate-400 dark:bg-slate-500';
}

export default function SchedulesPage() {
  const push = useToastStore((s) => s.push);
  const {
    visibleItems,
    filteredTotal,
    tasks,
    loading,
    error,
    query,
    page,
    pageSize,
    editing,
    editingId,
    saving,
    selectedIds,
    expandedId,
    timelineById,
    timelineLoadingId,
  } = useSchedulesStore();
  const {
    load,
    setQuery,
    setPage,
    setPageSize,
    startCreate,
    startEdit,
    cancelEdit,
    save,
    remove,
    runNow,
    pause,
    resume,
    toggleTimeline,
    toggleSelect,
    toggleSelectAllVisible,
    clearSelection,
    bulkRun,
    bulkRemove,
  } = useSchedulesStore();

  const [confirmDeleteId, setConfirmDeleteId] = useState<number | null>(null);
  const [confirmBulkDelete, setConfirmBulkDelete] = useState(false);

  useEffect(() => {
    void load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const totalPages = Math.max(1, Math.ceil(filteredTotal / pageSize));
  const allVisibleSelected = visibleItems.length > 0 && visibleItems.every((s) => selectedIds.includes(s.id));

  const toastError = (fallback: string) => push(useSchedulesStore.getState().error || fallback, 'error');

  const handleSave = (draft: ScheduleDraft) => {
    void save(draft).then((ok) => {
      if (ok) push('计划已保存', 'success');
      else toastError('保存失败');
    });
  };

  const handleRemove = (id: number) => {
    setConfirmDeleteId(null);
    void remove(id).then((ok) => {
      if (ok) push('计划已删除', 'success');
      else toastError('删除失败');
    });
  };

  const handleBulkRemove = () => {
    setConfirmBulkDelete(false);
    void bulkRemove().then((ok) => {
      if (ok) push('选中计划已删除', 'success');
      else toastError('批量删除失败');
    });
  };

  const handleRunNow = (id: number) => {
    void runNow(id).then((ok) => {
      const err = useSchedulesStore.getState().error;
      if (ok && err) push(err, 'info');
      else if (ok) push('已立即运行', 'success');
      else toastError('立即运行失败');
    });
  };

  const handleBulkRun = () => {
    void bulkRun().then((started) => {
      const err = useSchedulesStore.getState().error;
      if (err) push(`已启动 ${started} 个任务,但有未完成项:${err}`, 'info');
      else push(`已立即运行 ${started} 个任务`, 'success');
    });
  };

  const handleToggle = (id: number, action: 'pause' | 'resume') => {
    const fn = action === 'pause' ? pause : resume;
    void fn(id).then((ok) => {
      if (ok) push(action === 'pause' ? '计划已暂停' : '计划已启用', 'success');
      else toastError(action === 'pause' ? '暂停失败' : '启用失败');
    });
  };

  return (
    <div className="mx-auto flex w-full max-w-7xl flex-col gap-4 p-4 sm:p-6">
      {/* 标题行 */}
      <div className="flex items-center justify-between gap-4">
        <div className="flex items-center gap-2">
          <CalendarClock className="h-5 w-5 text-slate-500 dark:text-slate-400" />
          <h1 className="text-lg font-semibold">计划任务</h1>
          <span className="text-xs text-slate-400 dark:text-slate-500">
            按北京时间或系统时区控制任务的开始、暂停和恢复
          </span>
        </div>
        <button
          type="button"
          onClick={startCreate}
          className="flex items-center gap-1.5 rounded-md bg-emerald-600 px-3 py-1.5 text-sm text-white hover:bg-emerald-500"
        >
          <Plus className="h-4 w-4" />
          新建计划
        </button>
      </div>

      {error && (
        <div className="rounded-md border border-red-300 bg-red-50 px-3 py-2 text-sm text-red-600 dark:border-red-800 dark:bg-red-950/40 dark:text-red-400">
          {error}
        </div>
      )}

      {editing && (
        <ScheduleFormPanel
          key={editingId != null ? `edit-${editingId}` : 'create'}
          draft={editing}
          editing={editingId != null}
          tasks={tasks}
          saving={saving}
          onCancel={cancelEdit}
          onSave={handleSave}
        />
      )}

      {loading && visibleItems.length === 0 ? (
        <p className="py-12 text-center text-sm text-slate-400 dark:text-slate-500">加载计划中…</p>
      ) : visibleItems.length === 0 && filteredTotal === 0 && !query ? (
        <EmptyState
          icon={CalendarClock}
          title="暂无计划任务"
          hint="点击「新建计划」,为扫描任务设置每周时间窗或一次性运行。"
          action={
            <button
              type="button"
              onClick={startCreate}
              className="rounded-md bg-emerald-600 px-3 py-1.5 text-sm text-white hover:bg-emerald-500"
            >
              新建计划
            </button>
          }
        />
      ) : (
        <>
          {/* 筛选条 + 选择操作条 */}
          <div className="flex flex-wrap items-center gap-2">
            <div className="w-64">
              <DebouncedSearch value={query} onChange={setQuery} onSearch={setQuery} placeholder="检索计划名称/ID/周期/任务…" />
            </div>
            <div className="w-28">
              <Select value={String(pageSize)} onChange={(v) => setPageSize(Number(v))} options={PAGE_SIZE_OPTIONS} />
            </div>
            <span className="text-xs text-slate-400 dark:text-slate-500">共 {filteredTotal} 条</span>
          </div>

          {selectedIds.length > 0 && (
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-emerald-500/30 bg-emerald-500/5 px-3 py-2">
              <span className="text-sm">已选 {selectedIds.length} 个计划</span>
              <div className="flex flex-wrap gap-2">
                <button
                  type="button"
                  onClick={handleBulkRun}
                  className="flex items-center gap-1.5 rounded-md border border-slate-300 px-3 py-1.5 text-sm text-slate-600 hover:bg-slate-100 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800"
                >
                  <Zap className="h-4 w-4" />
                  立即运行
                </button>
                <button
                  type="button"
                  onClick={() => setConfirmBulkDelete(true)}
                  className="flex items-center gap-1.5 rounded-md border border-red-300 px-3 py-1.5 text-sm text-red-600 hover:bg-red-50 dark:border-red-800 dark:text-red-400 dark:hover:bg-red-950/40"
                >
                  <Trash2 className="h-4 w-4" />
                  删除
                </button>
                <button
                  type="button"
                  onClick={clearSelection}
                  className="rounded-md px-3 py-1.5 text-sm text-slate-500 hover:bg-slate-100 dark:text-slate-400 dark:hover:bg-slate-800"
                >
                  清空选择
                </button>
              </div>
            </div>
          )}

          {/* 表格 */}
          <div className="overflow-x-auto rounded-xl border border-slate-200 dark:border-slate-800">
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b border-slate-200 text-left text-xs text-slate-500 dark:border-slate-800 dark:text-slate-400">
                  <th className="w-10 px-3 py-2.5">
                    <input
                      type="checkbox"
                      checked={allVisibleSelected}
                      onChange={(e) => toggleSelectAllVisible(e.target.checked)}
                      aria-label="全选本页"
                    />
                  </th>
                  <th className="px-4 py-2.5 font-medium">ID</th>
                  <th className="px-4 py-2.5 font-medium">名称</th>
                  <th className="px-4 py-2.5 font-medium">运行周期</th>
                  <th className="hidden px-4 py-2.5 font-medium lg:table-cell">时间窗口</th>
                  <th className="hidden px-4 py-2.5 font-medium xl:table-cell">下次执行</th>
                  <th className="hidden px-4 py-2.5 font-medium md:table-cell">绑定任务</th>
                  <th className="px-4 py-2.5 font-medium">状态</th>
                  <th className="px-4 py-2.5 text-right font-medium">操作</th>
                </tr>
              </thead>
              <tbody>
                {visibleItems.map((item) => (
                  <ScheduleRow
                    key={item.id}
                    item={item}
                    selected={selectedIds.includes(item.id)}
                    expanded={expandedId === item.id}
                    timeline={timelineById[item.id]}
                    timelineLoading={timelineLoadingId === item.id}
                    onSelect={(on) => toggleSelect(item.id, on)}
                    onToggleTimeline={() => void toggleTimeline(item.id)}
                    onEdit={() => startEdit(item)}
                    onPause={() => handleToggle(item.id, 'pause')}
                    onResume={() => handleToggle(item.id, 'resume')}
                    onRun={() => handleRunNow(item.id)}
                    onDelete={() => setConfirmDeleteId(item.id)}
                  />
                ))}
                {visibleItems.length === 0 && (
                  <tr>
                    <td colSpan={9} className="px-4 py-8 text-center text-sm text-slate-400 dark:text-slate-500">
                      没有匹配的计划任务。
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>

          <Pagination page={page} totalPages={totalPages} total={filteredTotal} onPage={setPage} />
        </>
      )}

      <ConfirmDialog
        open={confirmDeleteId != null}
        title="删除计划"
        message={`确定删除计划 #${confirmDeleteId ?? ''} 吗?已绑定的任务不会被删除。`}
        danger
        onConfirm={() => confirmDeleteId != null && handleRemove(confirmDeleteId)}
        onCancel={() => setConfirmDeleteId(null)}
      />
      <ConfirmDialog
        open={confirmBulkDelete}
        title="批量删除计划"
        message={`确定删除选中的 ${selectedIds.length} 个计划吗?`}
        danger
        onConfirm={handleBulkRemove}
        onCancel={() => setConfirmBulkDelete(false)}
      />
    </div>
  );
}

/** 单行 + 展开的时间线子行。 */
function ScheduleRow({
  item,
  selected,
  expanded,
  timeline,
  timelineLoading,
  onSelect,
  onToggleTimeline,
  onEdit,
  onPause,
  onResume,
  onRun,
  onDelete,
}: {
  item: Schedule;
  selected: boolean;
  expanded: boolean;
  timeline?: Schedule;
  timelineLoading: boolean;
  onSelect: (on: boolean) => void;
  onToggleTimeline: () => void;
  onEdit: () => void;
  onPause: () => void;
  onResume: () => void;
  onRun: () => void;
  onDelete: () => void;
}) {
  return (
    <>
      <tr
        className={`border-b border-slate-100 dark:border-slate-800/60 ${selected ? 'bg-emerald-500/5' : ''} ${
          expanded ? '' : 'last:border-0'
        }`}
      >
        <td className="px-3 py-2.5">
          <input type="checkbox" checked={selected} onChange={(e) => onSelect(e.target.checked)} aria-label={`选择计划 ${item.name}`} />
        </td>
        <td className="px-4 py-2.5 font-mono text-xs text-slate-500 dark:text-slate-400">{item.id}</td>
        <td className="max-w-40 truncate px-4 py-2.5 font-medium" title={item.name}>
          {item.name}
        </td>
        <td className="px-4 py-2.5 text-xs">{describePeriod(item)}</td>
        <td className="hidden whitespace-nowrap px-4 py-2.5 text-xs lg:table-cell">{describeWindow(item)}</td>
        <td className="hidden whitespace-nowrap px-4 py-2.5 text-xs text-slate-500 dark:text-slate-400 xl:table-cell">
          {item.enabled && item.status !== 'completed' ? (
            <>
              <div>开始:{nextWindowLabel(item.nextStart, item.timezone)}</div>
              {item.nextEnd && <div>结束:{nextWindowLabel(item.nextEnd, item.timezone)}</div>}
            </>
          ) : (
            '—'
          )}
        </td>
        <td className="hidden max-w-32 truncate px-4 py-2.5 text-xs md:table-cell" title={item.taskIds.map((id) => `#${id}`).join(', ')}>
          {item.taskIds.length > 0 ? item.taskIds.map((id) => `#${id}`).join(', ') : '无'}
        </td>
        <td className="px-4 py-2.5">
          <StatusPill schedule={item} />
          <div className="mt-1 text-xs text-slate-400 dark:text-slate-500">{timezoneLabel(item)}</div>
          {item.lastError && (
            <div className="mt-1 max-w-40 truncate text-xs text-red-600 dark:text-red-400" title={item.lastError}>
              {item.lastError}
            </div>
          )}
        </td>
        <td className="px-4 py-2.5">
          <div className="flex flex-wrap items-center justify-end gap-1.5">
            <button
              type="button"
              onClick={onToggleTimeline}
              className="flex items-center gap-1 rounded-md border border-slate-300 px-2 py-1 text-xs text-slate-600 hover:bg-slate-100 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800"
            >
              {expanded ? <ChevronDown className="h-3.5 w-3.5" /> : <ChevronRight className="h-3.5 w-3.5" />}
              时间线
            </button>
            <button
              type="button"
              onClick={onEdit}
              className="rounded-md border border-slate-300 px-2 py-1 text-xs text-slate-600 hover:bg-slate-100 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800"
            >
              编辑
            </button>
            {item.enabled ? (
              <button
                type="button"
                onClick={onPause}
                className="flex items-center gap-1 rounded-md border border-amber-300 px-2 py-1 text-xs text-amber-600 hover:bg-amber-50 dark:border-amber-800 dark:text-amber-400 dark:hover:bg-amber-950/40"
              >
                <Pause className="h-3.5 w-3.5" />
                暂停
              </button>
            ) : (
              <button
                type="button"
                onClick={onResume}
                className="flex items-center gap-1 rounded-md border border-emerald-300 px-2 py-1 text-xs text-emerald-600 hover:bg-emerald-50 dark:border-emerald-800 dark:text-emerald-400 dark:hover:bg-emerald-950/40"
              >
                <Play className="h-3.5 w-3.5" />
                启用
              </button>
            )}
            <button
              type="button"
              onClick={onRun}
              className="flex items-center gap-1 rounded-md border border-slate-300 px-2 py-1 text-xs text-slate-600 hover:bg-slate-100 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800"
            >
              <Zap className="h-3.5 w-3.5" />
              立即运行
            </button>
            <button
              type="button"
              onClick={onDelete}
              aria-label={`删除计划 ${item.name}`}
              className="rounded-md p-1 text-slate-400 hover:bg-red-50 hover:text-red-600 dark:hover:bg-red-950/40 dark:hover:text-red-400"
            >
              <Trash2 className="h-4 w-4" />
            </button>
          </div>
        </td>
      </tr>
      {expanded && (
        <tr className="border-b border-slate-100 dark:border-slate-800/60">
          <td colSpan={9} className="bg-slate-50/60 px-4 py-3 dark:bg-slate-900/60">
            <TimelinePanel schedule={timeline} loading={timelineLoading} />
          </td>
        </tr>
      )}
    </>
  );
}

/** 运行时间线(最近 20 条,新→旧;上游 ScheduleTimeline 语义)。 */
function TimelinePanel({ schedule, loading }: { schedule?: Schedule; loading: boolean }) {
  const events = schedule?.history ?? [];
  if (loading) return <p className="py-3 text-sm text-slate-400 dark:text-slate-500">时间线加载中…</p>;
  if (events.length === 0)
    return (
      <p className="py-3 text-sm text-slate-400 dark:text-slate-500">
        暂无运行记录,计划进入第一个窗口后会显示时间线。
      </p>
    );
  return (
    <div className="flex flex-col gap-2">
      <div className="text-xs font-medium text-slate-500 dark:text-slate-400">
        运行时间线 · 最近 {Math.min(events.length, 20)} 条记录
      </div>
      <div className="flex flex-col">
        {events.slice(0, 20).map((event, index) => (
          <div key={event.id} className="relative flex gap-3 pb-3 last:pb-0">
            {index < Math.min(events.length, 20) - 1 && (
              <span aria-hidden="true" className="absolute bottom-0 left-[5px] top-4 w-px bg-slate-200 dark:bg-slate-700" />
            )}
            <span className={`relative mt-1.5 h-3 w-3 shrink-0 rounded-full ${historyDotClass(event)}`} title={historyActionLabel(event.action)} />
            <div className="min-w-0 flex-1 rounded-md border border-slate-200 px-3 py-2 dark:border-slate-800">
              <div className="flex flex-wrap items-center gap-2 text-xs">
                <span className={`rounded-full px-2 py-0.5 ${event.success ? 'bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-300' : 'bg-red-500/10 text-red-600 dark:text-red-400'}`}>
                  {historyActionLabel(event.action)}
                </span>
                <span className="text-slate-400 dark:text-slate-500">{formatScheduleTime(event.createdAt)}</span>
                <span className="text-slate-400 dark:text-slate-500">{event.taskId ? `任务 #${event.taskId}` : '计划'}</span>
              </div>
              {event.message && (
                <div className={`mt-1 text-xs ${event.success ? 'text-slate-500 dark:text-slate-400' : 'text-red-600 dark:text-red-400'}`}>
                  {event.message}
                </div>
              )}
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}
