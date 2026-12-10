import { CalendarDays, X } from 'lucide-react';

export interface FindingDateRange {
  from: string;
  to: string;
}

/** 本地日期+时间 → UTC ISO(RFC3339);server 端 time.Parse(RFC3339) 失败即忽略该条件。 */
function toIso(date: string, time: string): string {
  if (!date) return '';
  const ms = Date.parse(`${date}T${time || '00:00'}:00`);
  return Number.isNaN(ms) ? '' : new Date(ms).toISOString();
}

function isoToLocalParts(iso: string): { date: string; time: string } | null {
  if (!iso) return null;
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return null;
  const pad = (n: number) => String(n).padStart(2, '0');
  return {
    date: `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`,
    time: `${pad(d.getHours())}:${pad(d.getMinutes())}`,
  };
}

/** 日期筛选:起止日期 + 时间,产出 RFC3339(UTC);上游 finding-date-filter 桌面化(原生控件替代 Calendar)。 */
export default function FindingDateFilter({
  from,
  to,
  onChange,
}: {
  from: string;
  to: string;
  onChange: (from: string, to: string) => void;
}) {
  const fromParts = isoToLocalParts(from);
  const toParts = isoToLocalParts(to);
  const active = Boolean(from || to);

  const emit = (next: { fromDate?: string; fromTime?: string; toDate?: string; toTime?: string }) => {
    const f = toIso(next.fromDate ?? fromParts?.date ?? '', next.fromTime ?? fromParts?.time ?? '00:00');
    const t = toIso(next.toDate ?? toParts?.date ?? '', next.toTime ?? toParts?.time ?? '23:59');
    onChange(f, t);
  };

  return (
    <div
      className={`flex items-center gap-1 rounded-md border px-2 py-1 text-xs ${
        active
          ? 'border-emerald-500 text-emerald-600 dark:text-emerald-400'
          : 'border-slate-300 text-slate-500 dark:border-slate-700 dark:text-slate-400'
      }`}
    >
      <CalendarDays className="h-4 w-4 shrink-0" aria-hidden="true" />
      <input
        type="date"
        aria-label="开始日期"
        value={fromParts?.date ?? ''}
        onChange={(e) => emit({ fromDate: e.target.value, fromTime: e.target.value ? '00:00' : '' })}
        className="w-28 bg-transparent outline-none [color-scheme:light] dark:[color-scheme:dark]"
      />
      <span>→</span>
      <input
        type="date"
        aria-label="结束日期"
        value={toParts?.date ?? ''}
        onChange={(e) => emit({ toDate: e.target.value, toTime: e.target.value ? '23:59' : '' })}
        className="w-28 bg-transparent outline-none [color-scheme:light] dark:[color-scheme:dark]"
      />
      {active && (
        <button
          type="button"
          aria-label="清除日期筛选"
          onClick={() => onChange('', '')}
          className="rounded p-0.5 hover:bg-slate-100 dark:hover:bg-slate-800"
        >
          <X className="h-3.5 w-3.5" />
        </button>
      )}
    </div>
  );
}
