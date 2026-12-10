import { useState, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { ChevronRight, Folder, FolderOpen } from 'lucide-react';
import SeverityBadge from '@/components/finding/SeverityBadge';
import Pagination from '@/components/common/Pagination';
import EmptyState from '@/components/common/EmptyState';
import type { FindingCaseRowVm, FindingRow } from '@/stores/useFindingsStore';

/** 严重度计数(critical/high/medium/low,0 置灰)——upstream FindingSeverityCounts 语义。 */
function SeverityCounts({ row }: { row: { critical: number; high: number; medium: number; low: number } }) {
  const items: [string, number, string][] = [
    ['严重', row.critical, 'text-red-600 dark:text-red-400'],
    ['高危', row.high, 'text-orange-500'],
    ['中危', row.medium, 'text-amber-500'],
    ['低危', row.low, 'text-sky-500'],
  ];
  return (
    <span className="inline-flex items-center gap-1 text-xs tabular-nums" title="严重/高危/中危/低危">
      {items.map(([label, n, tone]) => (
        <span key={label} className={n > 0 ? tone : 'text-slate-300 dark:text-slate-600'}>
          {label} {n}
        </span>
      ))}
    </span>
  );
}

function MemberRow({ finding, onOpen }: { finding: FindingRow; onOpen: (f: FindingRow) => void }) {
  return (
    <button
      type="button"
      onClick={() => onOpen(finding)}
      className="flex min-w-0 w-full flex-wrap items-center gap-3 border-b border-slate-100 px-4 py-2.5 text-left text-sm last:border-0 hover:bg-slate-50 dark:border-slate-800/60 dark:hover:bg-slate-800/40"
    >
      <SeverityBadge severity={finding.severity} />
      <span className="min-w-0 flex-1">
        <span className="block truncate font-medium">
          #{finding.findingId || finding.id} {finding.name}
        </span>
        <span className="block truncate text-xs text-slate-500 dark:text-slate-400">{finding.summary}</span>
      </span>
      <span className="shrink-0 font-mono text-xs text-slate-400">{finding.vulnclass}</span>
      <span className="shrink-0 text-xs text-slate-500 dark:text-slate-400">{finding.status}</span>
    </button>
  );
}

/** case 折叠夹:标题/归属任务/资产/最近发现时间 + 严重度计数;展开显示代表发现,标题链接进 case 页(Task 15)。 */
function CaseFolder({
  row,
  onOpenFinding,
}: {
  row: FindingCaseRowVm & { caseRow: NonNullable<FindingCaseRowVm['caseRow']> };
  onOpenFinding: (f: FindingRow) => void;
}) {
  const [open, setOpen] = useState(false);
  const c = row.caseRow;
  const stale = c.reportVersion !== c.version;
  return (
    <div className="overflow-hidden rounded-xl border border-slate-200 bg-white dark:border-slate-800 dark:bg-slate-900">
      <div className={`flex min-w-0 flex-wrap items-center gap-3 px-4 py-3 ${open ? 'bg-slate-50 dark:bg-slate-800/60' : ''}`}>
        <button
          type="button"
          aria-label={open ? `折叠 ${c.title}` : `展开 ${c.title}`}
          aria-expanded={open}
          onClick={() => setOpen((v) => !v)}
          className="shrink-0 rounded p-0.5 text-slate-400 hover:text-slate-600 dark:hover:text-slate-300"
        >
          <ChevronRight className={`h-4 w-4 transition-transform ${open ? 'rotate-90' : ''}`} />
        </button>
        {open ? (
          <FolderOpen className="h-4 w-4 shrink-0 text-emerald-600 dark:text-emerald-400" />
        ) : (
          <Folder className="h-4 w-4 shrink-0 text-slate-400" />
        )}
        <div className="min-w-0 flex-1 basis-64">
          <p className="truncate text-sm font-medium">
            <Link to={`/findings/case?id=${c.id}`} className="hover:text-emerald-600 dark:hover:text-emerald-400">
              {c.title || `案例 #${c.id}`}
            </Link>
          </p>
          <p className="truncate text-xs text-slate-500 dark:text-slate-400">
            {c.reason || '整合漏洞簇'} · {c.count} 个发现 · 报告{stale ? '待更新' : '最新'}
            {c.taskName ? ` · ${c.taskName}` : ''}
          </p>
        </div>
        <SeverityCounts row={c} />
      </div>
      {open && (
        <div className="border-t border-slate-200 dark:border-slate-800">
          {c.taskDescription && (
            <p className="truncate border-b border-slate-100 px-4 py-1.5 text-xs text-slate-500 dark:border-slate-800/60 dark:text-slate-400" title={c.taskDescription}>
              任务:{c.taskDescription}
            </p>
          )}
          {(c.assets ?? []).length > 0 && (
            <p className="flex flex-wrap items-center gap-1 border-b border-slate-100 px-4 py-1.5 text-xs text-slate-500 dark:border-slate-800/60 dark:text-slate-400">
              资产:
              {(c.assets ?? []).slice(0, 4).map((a) => (
                <code key={a.id} className="max-w-48 truncate rounded bg-slate-100 px-1 dark:bg-slate-800" title={`${a.type} · ${a.label}`}>
                  {a.label}
                </code>
              ))}
              {c.assetCount > 4 ? <span>+{c.assetCount - 4}</span> : null}
            </p>
          )}
          {row.finding ? <MemberRow finding={row.finding} onOpen={onOpenFinding} /> : null}
        </div>
      )}
    </div>
  );
}

/** case 分组列表(finding-cases):case 折叠夹 + 未整合单漏洞行;分页与筛选联动由页面注入。 */
export default function FindingCaseList({
  rows,
  loading,
  error,
  page,
  pageSize,
  total,
  onPage,
  onRetry,
  onOpenFinding,
  header,
}: {
  rows: FindingCaseRowVm[];
  loading: boolean;
  error: string | null;
  page: number;
  pageSize: number;
  total: number;
  onPage: (p: number) => void;
  onRetry?: () => void;
  onOpenFinding: (f: FindingRow) => void;
  /** 列表上方附加内容(如任务分组导航) */
  header?: ReactNode;
}) {
  const totalPages = Math.max(1, Math.ceil(total / pageSize));
  return (
    <div className="flex min-w-0 flex-col gap-3">
      {header}
      {error && (
        <div className="flex items-center justify-between gap-2 rounded-md bg-red-500/10 px-3 py-2 text-sm text-red-500">
          <span>加载 case 分组失败:{error}</span>
          {onRetry && (
            <button type="button" onClick={onRetry} className="rounded border border-red-400 px-2 py-0.5 text-xs">
              重试
            </button>
          )}
        </div>
      )}
      {!error && loading && rows.length === 0 && <div className="py-10 text-center text-sm text-slate-500">加载中…</div>}
      {!error && !loading && rows.length === 0 && (
        <EmptyState icon={Folder} title="还没有 case 分组" hint="任务产出漏洞并整合成案例后,会在这里按簇展示。" />
      )}
      {rows.map((row, i) =>
        row.caseRow ? (
          <CaseFolder key={`case:${row.caseRow.id}:${i}`} row={row as FindingCaseRowVm & { caseRow: NonNullable<FindingCaseRowVm['caseRow']> }} onOpenFinding={onOpenFinding} />
        ) : row.finding ? (
          <div key={`finding:${row.finding.findingId || row.finding.id}:${i}`} className="overflow-hidden rounded-xl border border-slate-200 bg-white dark:border-slate-800 dark:bg-slate-900">
            <MemberRow finding={row.finding} onOpen={onOpenFinding} />
          </div>
        ) : null,
      )}
      {rows.length > 0 && (
        <Pagination page={page} totalPages={totalPages} total={total} onPage={onPage} />
      )}
    </div>
  );
}
