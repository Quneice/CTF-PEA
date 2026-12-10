import { CheckSquare, X } from 'lucide-react';
import { FINDING_STATUSES } from '@/stores/findingDto';

const SEVERITY_OPTIONS: { value: string; label: string }[] = [
  { value: 'critical', label: '严重' },
  { value: 'high', label: '高危' },
  { value: 'medium', label: '中危' },
  { value: 'low', label: '低危' },
];

export interface FindingsBatchBarProps {
  selectedCount: number;
  /** 当前筛选命中的总数;「全选筛选结果」用它解释范围 */
  total: number;
  busy?: boolean;
  onSelectAllFiltered: () => void;
  onClear: () => void;
  onBatchStatus: (status: string) => void;
  onBatchSeverity: (severity: string) => void;
}

// 漏洞批量处置条:先选范围(本页勾选 / 整个筛选结果),再批量改状态或严重度。
export default function FindingsBatchBar({
  selectedCount,
  total,
  busy = false,
  onSelectAllFiltered,
  onClear,
  onBatchStatus,
  onBatchSeverity,
}: FindingsBatchBarProps) {
  const disabled = selectedCount === 0 || busy;
  return (
    <div className="flex shrink-0 flex-wrap items-center gap-2 rounded-lg border border-slate-200 bg-slate-50/60 px-2 py-1.5 text-xs dark:border-slate-800 dark:bg-slate-900/40">
      <span className="font-medium tabular-nums text-slate-600 dark:text-slate-300">
        已选 {selectedCount} / 当前筛选 {total}
      </span>
      <button
        type="button"
        onClick={onSelectAllFiltered}
        disabled={busy || total === 0}
        className="inline-flex items-center gap-1 rounded-md border border-slate-300 px-2 py-1 text-slate-500 hover:bg-slate-100 disabled:opacity-40 dark:border-slate-700 dark:text-slate-400 dark:hover:bg-slate-800"
      >
        <CheckSquare className="h-3.5 w-3.5" />
        全选筛选结果
      </button>
      <button
        type="button"
        onClick={onClear}
        disabled={selectedCount === 0 || busy}
        className="inline-flex items-center gap-1 rounded-md border border-slate-300 px-2 py-1 text-slate-500 hover:bg-slate-100 disabled:opacity-40 dark:border-slate-700 dark:text-slate-400 dark:hover:bg-slate-800"
      >
        <X className="h-3.5 w-3.5" />
        清空选择
      </button>
      <select
        aria-label="批量修改状态"
        value=""
        disabled={disabled}
        onChange={(e) => {
          if (e.target.value) onBatchStatus(e.target.value);
        }}
        className="input max-w-36"
      >
        <option value="">批量状态…</option>
        {FINDING_STATUSES.map((s) => (
          <option key={s.value} value={s.value}>
            {s.label}
          </option>
        ))}
      </select>
      <select
        aria-label="批量修改严重度"
        value=""
        disabled={disabled}
        onChange={(e) => {
          if (e.target.value) onBatchSeverity(e.target.value);
        }}
        className="input max-w-32"
      >
        <option value="">批量严重度…</option>
        {SEVERITY_OPTIONS.map((s) => (
          <option key={s.value} value={s.value}>
            {s.label}
          </option>
        ))}
      </select>
      {busy && <span className="text-slate-400">处理中…</span>}
    </div>
  );
}
