import { useEffect, useMemo, useState } from 'react';
import { Archive, RotateCcw, Trash2 } from 'lucide-react';
import ConfirmDialog from '@/components/common/ConfirmDialog';
import DebouncedSearch from '@/components/common/DebouncedSearch';
import Drawer from '@/components/common/Drawer';
import EmptyState from '@/components/common/EmptyState';
import Pagination from '@/components/common/Pagination';
import Select from '@/components/common/Select';
import { formatDate, formatBytes } from '@/lib/formatters';
import { ARCHIVE_PAGE_SIZE, useTasksStore } from '@/stores/useTasksStore';
import { useToastStore } from '@/stores/useToastStore';
import type { TaskArchive } from '@/lib/types';

/** 处理中的归档状态不可选中/恢复/删除(上游 ARCHIVE_PROCESSING_STATES)。 */
const PROCESSING_STATES = new Set<TaskArchive['state']>([
  'archive_queued',
  'archiving',
  'restore_queued',
  'restoring',
  'delete_queued',
  'deleting',
]);
const CAN_RESTORE = new Set<TaskArchive['state']>(['ready', 'restore_failed']);
const CAN_DELETE = new Set<TaskArchive['state']>(['ready', 'delete_failed']);
const ARCHIVE_STATE_LABELS: Record<string, string> = {
  archive_queued: '归档排队中',
  archiving: '归档中',
  archive_failed: '归档失败',
  ready: '已归档',
  restore_queued: '恢复排队中',
  restoring: '恢复中',
  restore_failed: '恢复失败',
  delete_queued: '删除排队中',
  deleting: '删除中',
  delete_failed: '删除失败',
};

const STATE_FILTER_OPTIONS = [
  { value: 'archive_queued', label: ARCHIVE_STATE_LABELS.archive_queued },
  { value: 'archiving', label: ARCHIVE_STATE_LABELS.archiving },
  { value: 'ready', label: ARCHIVE_STATE_LABELS.ready },
  { value: 'restore_queued', label: ARCHIVE_STATE_LABELS.restore_queued },
  { value: 'restoring', label: ARCHIVE_STATE_LABELS.restoring },
  { value: 'delete_queued', label: ARCHIVE_STATE_LABELS.delete_queued },
  { value: 'deleting', label: ARCHIVE_STATE_LABELS.deleting },
  { value: 'archive_failed', label: ARCHIVE_STATE_LABELS.archive_failed },
  { value: 'restore_failed', label: ARCHIVE_STATE_LABELS.restore_failed },
  { value: 'delete_failed', label: ARCHIVE_STATE_LABELS.delete_failed },
];

interface ArchiveDrawerProps {
  open: boolean;
  onClose: () => void;
}

/** 归档库抽屉:服务端分页(page/size)+ 搜索/状态筛选 + 恢复/删除(单个与批量)。 */
export default function ArchiveDrawer({ open, onClose }: ArchiveDrawerProps) {
  const {
    archives,
    archivesTotal,
    archivesPage,
    archivesLoading,
    loadArchives,
    restoreArchives,
    deleteArchives,
  } = useTasksStore();
  const push = useToastStore((s) => s.push);
  const [query, setQuery] = useState('');
  const [stateFilter, setStateFilter] = useState('');
  const [selected, setSelected] = useState<Set<number>>(() => new Set());
  const [deletingIds, setDeletingIds] = useState<number[] | null>(null);

  useEffect(() => {
    if (!open) return;
    void loadArchives({ page: 1, q: query.trim() || undefined, state: stateFilter || undefined });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  useEffect(() => {
    if (!open) return;
    // 上游归档面板以 2s 轮询跟进归档/恢复/删除进度
    const timer = setInterval(() => {
      void loadArchives({ q: query.trim() || undefined, state: stateFilter || undefined });
    }, 2000);
    return () => clearInterval(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, query, stateFilter]);

  const selectable = useMemo(() => archives.filter((a) => !PROCESSING_STATES.has(a.state)), [archives]);
  const selectedIds = useMemo(() => [...selected], [selected]);
  const totalPages = Math.max(1, Math.ceil(archivesTotal / ARCHIVE_PAGE_SIZE));

  const toggle = (id: number) => {
    setSelected((cur) => {
      const next = new Set(cur);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };
  const allSelected = selectable.length > 0 && selectable.every((a) => selected.has(a.id));

  const runRestore = async (ids: number[]) => {
    if (ids.length > 100) {
      push('一次最多处理 100 个归档', 'error');
      return;
    }
    const ok = await restoreArchives(ids);
    if (ok) push(`已排队恢复 ${ids.length} 个归档,任务将回到列表`, 'success');
    else push('恢复失败', 'error');
    setSelected(new Set());
  };
  const runDelete = async (ids: number[]) => {
    if (ids.length > 100) {
      push('一次最多处理 100 个归档', 'error');
      return;
    }
    const ok = await deleteArchives(ids);
    if (ok) push(`已排队删除 ${ids.length} 个归档`, 'success');
    else push('删除归档失败', 'error');
    setSelected(new Set());
    setDeletingIds(null);
  };

  return (
    <Drawer open={open} onClose={onClose} title="归档库" width="42rem">
      <div className="space-y-3">
        <div className="flex flex-wrap items-center gap-2">
          <div className="w-48">
            <DebouncedSearch
              value={query}
              onChange={setQuery}
              placeholder="搜索归档…"
              onSearch={(v) =>
                void loadArchives({ page: 1, q: v.trim() || undefined, state: stateFilter || undefined })
              }
            />
          </div>
          <Select
            value={stateFilter}
            placeholder="全部状态"
            options={STATE_FILTER_OPTIONS}
            onChange={(v) => {
              setStateFilter(v);
              void loadArchives({ page: 1, q: query.trim() || undefined, state: v || undefined });
            }}
          />
          {selectedIds.length > 0 && (
            <>
              <span className="text-xs tabular-nums text-slate-500">已选 {selectedIds.length}</span>
              <button
                type="button"
                onClick={() => void runRestore(selectedIds)}
                className="inline-flex items-center gap-1 rounded-md border border-slate-300 px-2 py-1 text-xs hover:bg-slate-100 dark:border-slate-700 dark:hover:bg-slate-800"
              >
                <RotateCcw className="h-3.5 w-3.5" />
                批量恢复
              </button>
              <button
                type="button"
                onClick={() => setDeletingIds(selectedIds)}
                className="inline-flex items-center gap-1 rounded-md border border-red-300 px-2 py-1 text-xs text-red-600 hover:bg-red-500/10 dark:border-red-500/40 dark:text-red-400"
              >
                <Trash2 className="h-3.5 w-3.5" />
                批量删除
              </button>
            </>
          )}
        </div>

        {archivesLoading && archives.length === 0 ? (
          <p className="py-10 text-center text-sm text-slate-500">加载中…</p>
        ) : archives.length === 0 ? (
          <EmptyState icon={Archive} title="暂无归档" hint="任务列表中归档的任务会出现在这里" />
        ) : (
          <ul className="space-y-2">
            <li className="flex items-center gap-2 px-1 text-xs text-slate-500">
              <input
                type="checkbox"
                checked={allSelected}
                onChange={() =>
                  setSelected(allSelected ? new Set() : new Set(selectable.map((a) => a.id)))
                }
                aria-label="全选本页"
              />
              全选本页
            </li>
            {archives.map((a) => {
              const processing = PROCESSING_STATES.has(a.state);
              const canRestore = CAN_RESTORE.has(a.state);
              const canDelete = CAN_DELETE.has(a.state);
              return (
                <li
                  key={a.id}
                  className={`rounded-lg border border-slate-200 px-3 py-2 dark:border-slate-800 ${
                    selected.has(a.id) ? 'bg-emerald-500/5' : ''
                  }`}
                >
                  <div className="flex items-start justify-between gap-2">
                    <label className="flex min-w-0 items-start gap-2">
                      <input
                        type="checkbox"
                        className="mt-1"
                        disabled={processing}
                        checked={selected.has(a.id)}
                        onChange={() => toggle(a.id)}
                        aria-label={`选择归档 ${a.taskName}`}
                      />
                      <span className="min-w-0">
                        <span className="block truncate text-sm font-medium">{a.taskName || `任务 #${a.taskId}`}</span>
                        <span className="mt-0.5 block truncate text-xs text-slate-500 dark:text-slate-400">
                          #{a.taskId} · {a.taskGoal || a.taskDescription || '—'}
                        </span>
                        <span className="mt-0.5 block text-xs text-slate-400">
                          {formatDate(a.archivedAt || a.requestedAt)} · {formatBytes(a.originalSize)} →{' '}
                          {formatBytes(a.compressedSize)}
                          {a.categoryName ? ` · ${a.categoryName}` : ''}
                        </span>
                      </span>
                    </label>
                    <div className="flex shrink-0 flex-col items-end gap-1.5">
                      <span
                        className={`rounded-full px-2 py-0.5 text-xs ${
                          a.state === 'ready'
                            ? 'bg-sky-500/10 text-sky-600 dark:text-sky-400'
                            : a.state.endsWith('_failed')
                              ? 'bg-red-500/10 text-red-600 dark:text-red-400'
                              : 'bg-amber-500/10 text-amber-600 dark:text-amber-400'
                        }`}
                      >
                        {ARCHIVE_STATE_LABELS[a.state] ?? a.state}
                        {processing ? ` ${a.progress}%` : ''}
                      </span>
                      <div className="flex gap-1">
                        {canRestore && (
                          <button
                            type="button"
                            title="恢复到任务列表"
                            onClick={() => void runRestore([a.id])}
                            className="rounded p-1.5 text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800"
                          >
                            <RotateCcw className="h-4 w-4" />
                          </button>
                        )}
                        {canDelete && (
                          <button
                            type="button"
                            title="永久删除归档"
                            onClick={() => setDeletingIds([a.id])}
                            className="rounded p-1.5 text-slate-500 hover:bg-red-500/10 hover:text-red-500"
                          >
                            <Trash2 className="h-4 w-4" />
                          </button>
                        )}
                      </div>
                    </div>
                  </div>
                  {a.error && <p className="mt-1 truncate text-xs text-red-500">{a.error}</p>}
                </li>
              );
            })}
          </ul>
        )}

        <Pagination
          page={archivesPage}
          totalPages={totalPages}
          total={archivesTotal}
          onPage={(p) => void loadArchives({ page: p, q: query.trim() || undefined, state: stateFilter || undefined })}
        />
      </div>

      <ConfirmDialog
        open={deletingIds != null}
        danger
        title="删除归档"
        message={`确认永久删除 ${deletingIds?.length ?? 0} 个归档?归档包与关联任务数据将被清除,不可恢复。`}
        onCancel={() => setDeletingIds(null)}
        onConfirm={() => {
          if (deletingIds?.length) void runDelete(deletingIds);
          else setDeletingIds(null);
        }}
      />
    </Drawer>
  );
}
