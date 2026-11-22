import { useCallback, useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  DndContext,
  DragOverlay,
  PointerSensor,
  useDraggable,
  useSensor,
  useSensors,
  type DragEndEvent,
  type DragStartEvent,
} from '@dnd-kit/core';
import {
  Archive,
  GripVertical,
  ListChecks,
  MessageSquare,
  Pause,
  Play,
  Plus,
  Trash2,
} from 'lucide-react';
import DebouncedSearch from '@/components/common/DebouncedSearch';
import Pagination from '@/components/common/Pagination';
import StatusBadge from '@/components/common/StatusBadge';
import ArchiveDrawer from '@/components/task/ArchiveDrawer';
import BatchBar from '@/components/task/BatchBar';
import CategoryBoard, { categoryIdFromDropId } from '@/components/task/CategoryBoard';
import CreateTaskWizard from '@/components/task/CreateTaskWizard';
import { useTasksStore, type StatusFilter, type TaskRow } from '@/stores/useTasksStore';
import { useToastStore } from '@/stores/useToastStore';

/** 轮询间隔:沿用上游 POLL_MS(up:tasks/page.tsx 同款 10s)。 */
const POLL_MS = 10_000;

/** 上游语义:暂停=created/queued/running;恢复=paused;停止=非终态;归档=终态且未排队。 */
const PAUSABLE_STATUSES = new Set(['created', 'queued', 'running']);
const RESUMABLE_STATUSES = new Set(['paused']);
const STOPPABLE_STATUSES = new Set(['created', 'queued', 'running', 'paused']);
const ARCHIVABLE_STATUSES = new Set(['paused', 'done', 'failed', 'timeout']);

// 任务列表:分类横向板(拖拽归组)+ 批量控制 + 归档抽屉 + 模板创建 + 服务端分页参数。
export default function TasksPage() {
  const {
    visibleTasks,
    statusCounts,
    statusFilter,
    loading,
    error,
    load,
    setStatusFilter,
    control,
    remove,
    archiveTasks,
    moveTaskToCategory,
    batchControl,
    batchBusy,
    page,
    limit,
    setPage,
    categories,
    loadCategories,
    createCategory,
    renameCategory,
    deleteCategory,
  } = useTasksStore();
  const push = useToastStore((s) => s.push);

  const [wizardOpen, setWizardOpen] = useState(false);
  const [archivesOpen, setArchivesOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [selected, setSelected] = useState<Set<string>>(() => new Set());
  const [activeTask, setActiveTask] = useState<TaskRow | null>(null);
  const sensors = useSensors(useSensor(PointerSensor, { activationConstraint: { distance: 6 } }));

  useEffect(() => {
    void load();
    void loadCategories();
  }, [load, loadCategories]);

  // 上游 POLL_MS 轮询:状态在服务端推进,列表需定时拉取
  useEffect(() => {
    const timer = setInterval(() => void load(), POLL_MS);
    return () => clearInterval(timer);
  }, [load]);

  const filteredTasks = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return visibleTasks;
    return visibleTasks.filter(
      (t) =>
        t.name.toLowerCase().includes(q) ||
        t.description.toLowerCase().includes(q) ||
        t.goal.toLowerCase().includes(q) ||
        t.id.toLowerCase().includes(q),
    );
  }, [visibleTasks, query]);

  const totalPages = Math.max(1, Math.ceil(filteredTasks.length / limit));
  const effectivePage = Math.min(Math.max(1, page), totalPages);
  const pagedTasks = useMemo(
    () => filteredTasks.slice((effectivePage - 1) * limit, effectivePage * limit),
    [filteredTasks, effectivePage, limit],
  );
  const taskById = useMemo(() => new Map(visibleTasks.map((t) => [t.id, t])), [visibleTasks]);

  const selectedTasks = useMemo(
    () => filteredTasks.filter((t) => selected.has(t.id)),
    [filteredTasks, selected],
  );
  const pick = useCallback(
    (pred: (t: TaskRow) => boolean) => selectedTasks.filter(pred).map((t) => t.id),
    [selectedTasks],
  );
  const pausableIds = useMemo(() => pick((t) => PAUSABLE_STATUSES.has(t.status)), [pick]);
  const resumableIds = useMemo(() => pick((t) => RESUMABLE_STATUSES.has(t.status)), [pick]);
  const stoppableIds = useMemo(() => pick((t) => STOPPABLE_STATUSES.has(t.status)), [pick]);
  const archivableIds = useMemo(() => pick((t) => ARCHIVABLE_STATUSES.has(t.status)), [pick]);

  const toggleSelect = (id: string) =>
    setSelected((cur) => {
      const next = new Set(cur);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  const pageAllSelected = pagedTasks.length > 0 && pagedTasks.every((t) => selected.has(t.id));
  const toggleSelectPage = () =>
    setSelected((cur) => {
      const next = new Set(cur);
      if (pageAllSelected) pagedTasks.forEach((t) => next.delete(t.id));
      else pagedTasks.forEach((t) => next.add(t.id));
      return next;
    });

  const runBatchControl = async (ids: string[], action: 'pause' | 'resume' | 'stop') => {
    if (ids.length === 0) return;
    if (ids.length > 100) {
      push('一次最多批量操作 100 个任务', 'error');
      return;
    }
    const label = action === 'pause' ? '暂停' : action === 'resume' ? '启动' : '停止';
    const r = await batchControl(ids, action);
    if (r.ok > 0) push(`${label}成功 ${r.ok} 项`, 'success');
    if (r.failed > 0) push(`${label}失败 ${r.failed} 项`, 'error');
  };
  const runArchive = async (ids: string[]) => {
    if (ids.length === 0) return;
    if (ids.length > 100) {
      push('一次最多批量归档 100 个任务', 'error');
      return;
    }
    const ok = await archiveTasks(ids);
    if (ok) {
      push(`已排队归档 ${ids.length} 个任务,完成后可在归档库恢复`, 'success');
      setSelected(new Set());
    } else push('归档失败', 'error');
  };

  const onDragStart = (e: DragStartEvent) => {
    const taskId = (e.active.data.current?.taskId as string | undefined) ?? '';
    setActiveTask(taskId ? taskById.get(taskId) ?? null : null);
  };
  const onDragEnd = (e: DragEndEvent) => {
    setActiveTask(null);
    const taskId = e.active.data.current?.taskId as string | undefined;
    if (!taskId || e.over == null) return;
    const overId = String(e.over.id);
    let categoryId = categoryIdFromDropId(overId);
    if (categoryId === undefined && overId.startsWith('chip:')) {
      const target = taskById.get(overId.slice(5));
      categoryId = target ? (target.categoryId ?? null) : undefined;
    }
    if (categoryId === undefined) return;
    const current = taskById.get(taskId);
    if (current && (current.categoryId ?? null) === categoryId) return;
    void moveTaskToCategory(taskId, categoryId);
  };

  const filters: { key: StatusFilter; label: string }[] = [
    { key: 'all', label: '全部' },
    { key: 'created', label: '已创建' },
    { key: 'running', label: '运行中' },
    { key: 'paused', label: '已暂停' },
    { key: 'done', label: '已完成' },
    { key: 'failed', label: '失败' },
  ];

  return (
    <div className="space-y-4 p-6">
      <div className="flex items-center justify-between">
        <h1 className="text-lg font-semibold">任务</h1>
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => setArchivesOpen(true)}
            className="flex items-center gap-1.5 rounded-md border border-slate-300 px-3 py-1.5 text-sm text-slate-600 hover:bg-slate-100 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800"
          >
            <Archive className="h-4 w-4" />
            归档库
          </button>
          <button
            type="button"
            onClick={() => setWizardOpen(true)}
            className="flex items-center gap-1.5 rounded-md bg-emerald-600 px-3 py-1.5 text-sm text-white hover:bg-emerald-500"
          >
            <Plus className="h-4 w-4" />
            新建任务
          </button>
        </div>
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <div className="w-56">
          <DebouncedSearch value={query} onChange={setQuery} onSearch={setQuery} placeholder="搜索任务…" />
        </div>
        {filters.map(({ key, label }) => (
          <button
            key={key}
            type="button"
            onClick={() => setStatusFilter(key)}
            className={`rounded-full px-3 py-1 text-xs ${
              statusFilter === key
                ? 'bg-emerald-600 text-white'
                : 'bg-slate-100 text-slate-600 hover:bg-slate-200 dark:bg-slate-800 dark:text-slate-300 dark:hover:bg-slate-700'
            }`}
          >
            {label} {statusCounts[key]}
          </button>
        ))}
        <span className="text-xs tabular-nums text-slate-400">
          {filteredTasks.length}/{visibleTasks.length}
        </span>
      </div>

      <BatchBar
        count={selectedTasks.length}
        pausableIds={pausableIds}
        resumableIds={resumableIds}
        stoppableIds={stoppableIds}
        archivableIds={archivableIds}
        busy={batchBusy}
        onControl={(ids, action) => void runBatchControl(ids, action)}
        onArchive={(ids) => void runArchive(ids)}
        onClear={() => setSelected(new Set())}
      />

      {error && <p className="text-sm text-red-500">{error}</p>}

      <DndContext sensors={sensors} onDragStart={onDragStart} onDragEnd={onDragEnd}>
        <CategoryBoard
          categories={categories}
          tasks={visibleTasks}
          onCreateCategory={(name) => void createCategory(name)}
          onRenameCategory={(id, name) => void renameCategory(id, name)}
          onDeleteCategory={(id) => void deleteCategory(id)}
        />

        {loading && visibleTasks.length === 0 ? (
          <div className="py-16 text-center text-sm text-slate-500">加载中…</div>
        ) : pagedTasks.length === 0 ? (
          <div className="rounded-xl border border-dashed border-slate-300 p-10 text-center text-sm text-slate-500 dark:border-slate-700 dark:text-slate-400">
            <ListChecks className="mx-auto mb-2 h-8 w-8 opacity-40" />
            {visibleTasks.length === 0 ? '暂无任务,点击「新建任务」开始。' : '没有匹配的任务。'}
          </div>
        ) : (
          <ul className="divide-y divide-slate-200 rounded-xl border border-slate-200 bg-white dark:divide-slate-800 dark:border-slate-800 dark:bg-slate-900">
            <li className="flex items-center gap-2 px-4 py-2 text-xs text-slate-500">
              <input type="checkbox" checked={pageAllSelected} onChange={toggleSelectPage} aria-label="全选本页" />
              全选本页
            </li>
            {pagedTasks.map((t) => (
              <TaskItem
                key={t.id}
                task={t}
                selected={selected.has(t.id)}
                onToggle={() => toggleSelect(t.id)}
                onControl={(action) => void control(t.id, action)}
                onArchive={() => void runArchive([t.id])}
                onDelete={() => {
                  if (window.confirm(`确认删除任务「${t.name}」?`)) void remove(t.id);
                }}
              />
            ))}
          </ul>
        )}

        <Pagination
          page={effectivePage}
          totalPages={totalPages}
          total={filteredTasks.length}
          onPage={(p) => void setPage(Math.min(Math.max(1, p), totalPages))}
        />

        <DragOverlay>
          {activeTask && (
            <span className="inline-flex max-w-[16rem] items-center gap-2 rounded-lg border border-emerald-500/60 bg-white px-2.5 py-1.5 text-xs shadow-lg dark:bg-slate-900">
              <GripVertical className="h-3.5 w-3.5 text-slate-400" />
              <span className="truncate">{activeTask.name}</span>
              <StatusBadge status={activeTask.status} />
            </span>
          )}
        </DragOverlay>
      </DndContext>

      {wizardOpen && <CreateTaskWizard onClose={() => setWizardOpen(false)} />}
      <ArchiveDrawer open={archivesOpen} onClose={() => setArchivesOpen(false)} />
    </div>
  );
}

interface TaskItemProps {
  task: TaskRow;
  selected: boolean;
  onToggle: () => void;
  onControl: (action: 'pause' | 'resume') => void;
  onArchive: () => void;
  onDelete: () => void;
}

/** 单行任务卡:拖拽把手 + 多选 + 行内控制(暂停/恢复/归档/删除/对话)。 */
function TaskItem({ task, selected, onToggle, onControl, onArchive, onDelete }: TaskItemProps) {
  const { attributes, listeners, setNodeRef, isDragging } = useDraggable({
    id: `row:${task.id}`,
    data: { taskId: task.id },
  });
  const archivable = ARCHIVABLE_STATUSES.has(task.status);
  return (
    <li
      ref={setNodeRef}
      className={`flex items-center justify-between gap-3 px-4 py-3 ${isDragging ? 'opacity-40' : ''} ${
        selected ? 'bg-emerald-500/5' : ''
      }`}
    >
      <div className="flex min-w-0 items-center gap-2">
        <input
          type="checkbox"
          checked={selected}
          onChange={onToggle}
          aria-label={`选择任务 ${task.name}`}
        />
        <button
          type="button"
          {...attributes}
          {...listeners}
          aria-label={`拖拽任务 ${task.name}`}
          className="cursor-grab touch-none rounded p-0.5 text-slate-300 hover:text-slate-500 dark:text-slate-600 dark:hover:text-slate-400"
          title="拖入分类"
        >
          <GripVertical className="h-4 w-4" />
        </button>
        <div className="min-w-0">
          <div className="flex items-center gap-2">
            <Link to={`/tasks/${task.id}`} className="truncate text-sm font-medium hover:text-emerald-600">
              {task.name}
            </Link>
            {task.categoryName && (
              <span className="shrink-0 rounded bg-slate-100 px-1.5 py-0.5 text-[10px] text-slate-500 dark:bg-slate-800 dark:text-slate-400">
                {task.categoryName}
              </span>
            )}
          </div>
          <p className="mt-0.5 truncate text-xs text-slate-500 dark:text-slate-400">
            {task.goal || task.description || '—'} · 目标 {task.goalsMet}/{task.goalsTotal} · 漏洞 {task.findingsTotal}
          </p>
        </div>
      </div>
      <div className="flex shrink-0 items-center gap-2">
        <StatusBadge status={task.status} />
        {task.status === 'running' ? (
          <button
            type="button"
            title="暂停"
            onClick={() => onControl('pause')}
            className="rounded p-1.5 text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800"
          >
            <Pause className="h-4 w-4" />
          </button>
        ) : task.status === 'paused' ? (
          <button
            type="button"
            title="恢复"
            onClick={() => onControl('resume')}
            className="rounded p-1.5 text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800"
          >
            <Play className="h-4 w-4" />
          </button>
        ) : null}
        {archivable && (
          <button
            type="button"
            title="归档"
            onClick={onArchive}
            className="rounded p-1.5 text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800"
          >
            <Archive className="h-4 w-4" />
          </button>
        )}
        <Link
          to={`/chat?task=${task.id}`}
          className="rounded p-1.5 text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800"
          title="对话"
        >
          <MessageSquare className="h-4 w-4" />
        </Link>
        <button
          type="button"
          title="删除"
          onClick={onDelete}
          className="rounded p-1.5 text-slate-500 hover:bg-red-500/10 hover:text-red-500"
        >
          <Trash2 className="h-4 w-4" />
        </button>
      </div>
    </li>
  );
}
