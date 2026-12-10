import { useState } from 'react';
import { Link } from 'react-router-dom';
import { useDroppable } from '@dnd-kit/core';
import { SortableContext, useSortable, verticalListSortingStrategy } from '@dnd-kit/sortable';
import { FolderKanban, MoreHorizontal, Plus } from 'lucide-react';
import ConfirmDialog from '@/components/common/ConfirmDialog';
import DropdownMenu from '@/components/common/DropdownMenu';
import StatusBadge from '@/components/common/StatusBadge';
import type { TaskCategory } from '@/lib/types';
import type { TaskRow } from '@/stores/useTasksStore';

/** 分类板 droppable id 约定:cat:<分类id>;未分类=cat:none;非分类落点返回 undefined。 */
export function categoryIdFromDropId(dropId: string): number | null | undefined {
  if (dropId === 'cat:none') return null;
  if (!dropId.startsWith('cat:')) return undefined;
  const n = Number(dropId.slice(4));
  return Number.isFinite(n) ? n : undefined;
}

interface CategoryBoardProps {
  categories: TaskCategory[];
  /** 当前可见任务(用于列内任务卡与计数;server 返回全量时即全局) */
  tasks: TaskRow[];
  onCreateCategory: (name: string) => void;
  onRenameCategory: (id: number, name: string) => void;
  onDeleteCategory: (id: number) => void;
}

/** 分类横向板:每分类一列,任务卡可拖入/拖出(dnd-kit sortable);支持新建/重命名/删除。 */
export default function CategoryBoard({
  categories,
  tasks,
  onCreateCategory,
  onRenameCategory,
  onDeleteCategory,
}: CategoryBoardProps) {
  const [creating, setCreating] = useState(false);
  const [newName, setNewName] = useState('');
  const [renamingId, setRenamingId] = useState<number | null>(null);
  const [renameValue, setRenameValue] = useState('');
  const [deleting, setDeleting] = useState<TaskCategory | null>(null);

  const uncategorized = tasks.filter((t) => t.categoryId == null);
  const submitCreate = () => {
    const name = newName.trim();
    if (!name) return;
    onCreateCategory(name);
    setNewName('');
    setCreating(false);
  };
  const submitRename = () => {
    const name = renameValue.trim();
    if (renamingId != null && name) onRenameCategory(renamingId, name);
    setRenamingId(null);
  };

  return (
    <section aria-label="任务分类" data-testid="category-board">
      <div className="mb-1.5 flex items-center gap-2">
        <FolderKanban className="h-4 w-4 text-slate-400" />
        <h2 className="text-sm font-medium text-slate-600 dark:text-slate-300">分类</h2>
        <span className="text-xs text-slate-400">拖拽任务卡到分类列完成归组</span>
      </div>
      <div className="flex items-stretch gap-3 overflow-x-auto pb-2">
        <CategoryColumn
          name="未分类"
          tasks={uncategorized}
        />
        {categories.map((c) =>
          renamingId === c.id ? (
            <form
              key={c.id}
              onSubmit={(e) => {
                e.preventDefault();
                submitRename();
              }}
              className="flex w-64 shrink-0 flex-col gap-2 rounded-xl border border-emerald-500/50 p-3"
            >
              <input
                autoFocus
                className="input"
                value={renameValue}
                onChange={(e) => setRenameValue(e.target.value)}
                onBlur={submitRename}
                aria-label="分类名称"
              />
              <button type="submit" className="sr-only">保存</button>
            </form>
          ) : (
            <CategoryColumn
              key={c.id}
              category={c}
              name={c.name}
              tasks={tasks.filter((t) => t.categoryId === c.id)}
              onRename={(id) => {
                setRenamingId(id);
                setRenameValue(c.name);
              }}
              onDelete={(id) => setDeleting(categories.find((it) => it.id === id) ?? null)}
            />
          ),
        )}
        <div className="w-52 shrink-0">
          {creating ? (
            <form
              onSubmit={(e) => {
                e.preventDefault();
                submitCreate();
              }}
              className="flex flex-col gap-2 rounded-xl border border-dashed border-slate-300 p-3 dark:border-slate-700"
            >
              <input
                autoFocus
                className="input"
                placeholder="分类名称"
                value={newName}
                onChange={(e) => setNewName(e.target.value)}
                onBlur={() => {
                  if (!newName.trim()) setCreating(false);
                }}
                aria-label="新分类名称"
              />
              <button type="submit" className="sr-only">创建</button>
            </form>
          ) : (
            <button
              type="button"
              onClick={() => setCreating(true)}
              className="flex h-full min-h-[4rem] w-full flex-col items-center justify-center gap-1 rounded-xl border border-dashed border-slate-300 text-sm text-slate-500 hover:border-emerald-500/60 hover:text-emerald-600 dark:border-slate-700 dark:text-slate-400"
            >
              <Plus className="h-4 w-4" />
              新建分类
            </button>
          )}
        </div>
      </div>
      <ConfirmDialog
        open={deleting != null}
        danger
        title="删除分类"
        message={`确认删除分类「${deleting?.name ?? ''}」?分类下的任务将变为未分类。`}
        onCancel={() => setDeleting(null)}
        onConfirm={() => {
          if (deleting) onDeleteCategory(deleting.id);
          setDeleting(null);
        }}
      />
    </section>
  );
}

interface CategoryColumnProps {
  name: string;
  category?: TaskCategory;
  tasks: TaskRow[];
  onRename?: (id: number) => void;
  onDelete?: (id: number) => void;
}

function CategoryColumn({ name, category, tasks, onRename, onDelete }: CategoryColumnProps) {
  const dropId = category ? `cat:${category.id}` : 'cat:none';
  const { setNodeRef, isOver } = useDroppable({ id: dropId });
  return (
    <div
      className={`flex w-64 shrink-0 flex-col rounded-xl border p-2 transition-colors ${
        isOver
          ? 'border-emerald-500 bg-emerald-500/5'
          : 'border-slate-200 bg-slate-50/60 dark:border-slate-800 dark:bg-slate-900/60'
      }`}
    >
      <div className="mb-2 flex items-center justify-between gap-1 px-1">
        <span className="min-w-0 truncate text-sm font-medium" title={name}>
          {name}
          <span className="ml-1.5 text-xs text-slate-400 tabular-nums">{tasks.length}</span>
        </span>
        {category && (onRename || onDelete) && (
          <DropdownMenu
            trigger={
              <button
                type="button"
                aria-label={`分类操作:${name}`}
                className="rounded p-1 text-slate-400 hover:bg-slate-200 hover:text-slate-600 dark:hover:bg-slate-800 dark:hover:text-slate-300"
              >
                <MoreHorizontal className="h-4 w-4" />
              </button>
            }
            items={[
              ...(onRename ? [{ key: 'rename', label: '重命名', onSelect: () => onRename(category.id) }] : []),
              ...(onDelete
                ? [{ key: 'delete', label: '删除', danger: true, onSelect: () => onDelete(category.id) }]
                : []),
            ]}
          />
        )}
      </div>
      <div ref={setNodeRef} className="flex min-h-[4rem] flex-1 flex-col gap-1.5" data-testid={`cat-drop-${dropId}`}>
        <SortableContext
          items={tasks.map((t) => `chip:${t.id}`)}
          strategy={verticalListSortingStrategy}
        >
          {tasks.map((t) => (
            <TaskChip key={t.id} task={t} />
          ))}
        </SortableContext>
        {tasks.length === 0 && (
          <p className="m-auto text-xs text-slate-400 dark:text-slate-500">拖任务到此</p>
        )}
      </div>
    </div>
  );
}

/** 列内任务卡:sortable 拖拽源 + 点击进详情。 */
function TaskChip({ task }: { task: TaskRow }) {
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({
    id: `chip:${task.id}`,
    data: { taskId: task.id },
  });
  const style = transform
    ? { transform: `translate3d(${transform.x}px, ${transform.y}px, 0)`, transition }
    : undefined;
  return (
    <div
      ref={setNodeRef}
      style={style}
      {...attributes}
      {...listeners}
      className={`cursor-grab touch-none rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs shadow-sm hover:border-emerald-500/50 dark:border-slate-800 dark:bg-slate-900 ${
        isDragging ? 'opacity-40' : ''
      }`}
    >
      <div className="flex items-center justify-between gap-2">
        <Link
          to={`/tasks/${task.id}`}
          onClick={(e) => e.stopPropagation()}
          className="min-w-0 flex-1 truncate font-medium hover:text-emerald-600"
          title={task.name}
          draggable={false}
        >
          {task.name}
        </Link>
        <StatusBadge status={task.status} />
      </div>
    </div>
  );
}
