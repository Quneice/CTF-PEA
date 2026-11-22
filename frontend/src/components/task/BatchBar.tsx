import { Archive, Pause, Play, Square, X } from 'lucide-react';
import type { BatchControlAction } from '@/stores/useTasksStore';

interface BatchBarProps {
  /** 当前选中总数 */
  count: number;
  /** 各动作可作用的任务 id(上游语义:暂停=created/queued/running,启动=paused,归档=终态且未排队) */
  pausableIds: string[];
  resumableIds: string[];
  stoppableIds: string[];
  archivableIds: string[];
  busy: boolean;
  onControl: (ids: string[], action: BatchControlAction) => void;
  onArchive: (ids: string[]) => void;
  onClear: () => void;
}

function ActionButton({
  label,
  count,
  icon: Icon,
  busy,
  onClick,
}: {
  label: string;
  count: number;
  icon: typeof Pause;
  busy: boolean;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      disabled={busy}
      onClick={onClick}
      className="inline-flex items-center gap-1.5 rounded-md border border-slate-300 px-2.5 py-1 hover:bg-slate-100 disabled:cursor-not-allowed disabled:opacity-50 dark:border-slate-700 dark:hover:bg-slate-800"
    >
      <Icon className="h-3.5 w-3.5" />
      {label} {count}
    </button>
  );
}

/** 批量多选操作条:选中任务的动作集(启动/暂停/停止/归档),对照上游工具条的选中分支。 */
export default function BatchBar({
  count,
  pausableIds,
  resumableIds,
  stoppableIds,
  archivableIds,
  busy,
  onControl,
  onArchive,
  onClear,
}: BatchBarProps) {
  if (count === 0) return null;
  return (
    <div className="flex flex-wrap items-center gap-2 rounded-lg border border-emerald-500/40 bg-emerald-500/5 px-3 py-2 text-sm dark:border-emerald-500/30 dark:bg-emerald-500/10">
      <span className="tabular-nums text-slate-600 dark:text-slate-300">已选 {count} 项</span>
      <button
        type="button"
        onClick={onClear}
        className="inline-flex items-center gap-1 rounded px-2 py-1 text-slate-500 hover:bg-slate-100 dark:text-slate-400 dark:hover:bg-slate-800"
      >
        <X className="h-3.5 w-3.5" />
        取消选择
      </button>
      <span className="mx-1 h-4 w-px bg-slate-300 dark:bg-slate-700" />
      {resumableIds.length > 0 && (
        <ActionButton
          label="启动"
          count={resumableIds.length}
          icon={Play}
          busy={busy}
          onClick={() => onControl(resumableIds, 'resume')}
        />
      )}
      {pausableIds.length > 0 && (
        <ActionButton
          label="暂停"
          count={pausableIds.length}
          icon={Pause}
          busy={busy}
          onClick={() => onControl(pausableIds, 'pause')}
        />
      )}
      {stoppableIds.length > 0 && (
        <ActionButton
          label="停止"
          count={stoppableIds.length}
          icon={Square}
          busy={busy}
          onClick={() => onControl(stoppableIds, 'stop')}
        />
      )}
      {archivableIds.length > 0 && (
        <ActionButton
          label="归档"
          count={archivableIds.length}
          icon={Archive}
          busy={busy}
          onClick={() => onArchive(archivableIds)}
        />
      )}
    </div>
  );
}
