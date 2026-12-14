import { ChevronRight, FlaskConical, Search, MessageSquare } from 'lucide-react';
import ResizableTable from '@/components/common/ResizableTable';
import SeverityBadge from '@/components/finding/SeverityBadge';
import { FINDING_STATUSES, findingAssetHints } from '@/stores/findingDto';
import type { FindingRow } from '@/stores/useFindingsStore';

const SEVERITY_OPTIONS: { value: string; label: string }[] = [
  { value: 'critical', label: '严重' },
  { value: 'high', label: '高危' },
  { value: 'medium', label: '中危' },
  { value: 'low', label: '低危' },
];

const STATUS_OPTIONS = FINDING_STATUSES;

export interface FindingsTableSelection {
  /** findingId 字符串集合(全局发现页始终有 finding_id) */
  selectedIds: Set<string>;
  onToggle: (id: string) => void;
  /** 全选/取消全选本页 */
  onToggleAll: (ids: string[]) => void;
}

export interface FindingsTableActions {
  /** 行点击进详情(Task 14 路由;缺省行不可点) */
  onRowClick?: (f: FindingRow) => void;
  /** 行内改处置状态(PATCH status/severity);缺省渲染纯文本,保留 Phase 1 行为 */
  onStatusChange?: (f: FindingRow, status: string) => void;
  onSeverityChange?: (f: FindingRow, severity: string) => void;
  /** 发起复测(打开复测面板);进行中的复测由 activeRetestIds 标注角标 */
  onRetest?: (f: FindingRow) => void;
  /** 深挖(打开深挖对话框) */
  onDeepen?: (f: FindingRow) => void;
  /** 拉回对话页继续测试(跳 /chat?finding=&agent=pentest) */
  onChat?: (f: FindingRow) => void;
  /** 有进行中复测的 findingId 集合(复测中角标) */
  activeRetestIds?: Set<string>;
}

const SEVERITY_TONE: Record<string, string> = {
  critical: 'text-red-500',
  high: 'text-orange-500',
  medium: 'text-amber-600',
  low: 'text-sky-600',
};

// 发现表格:严重度/名称/类型/状态/任务/时间;行交互(详情/处置/复测/深挖)按需启用。
export default function FindingsTable({
  items,
  actions,
  selection,
}: {
  items: FindingRow[];
  actions?: FindingsTableActions;
  selection?: FindingsTableSelection;
}) {
  const hasActions = Boolean(actions);
  const pageIds = items.map((f) => f.findingId || f.id).filter(Boolean);
  const allPageSelected = pageIds.length > 0 && pageIds.every((id) => selection?.selectedIds.has(id));
  return (
    <div className="overflow-x-auto rounded-xl border border-slate-200 bg-white dark:border-slate-800 dark:bg-slate-900">
      <ResizableTable
        tableId={selection ? 'findings:select' : 'findings'}
        className="w-full text-sm"
      >
        <thead>
          <tr className="border-b border-slate-200 text-left text-xs text-slate-500 dark:border-slate-800 dark:text-slate-400">
            {selection && (
              <th className="w-10 px-3 py-2.5">
                <input
                  type="checkbox"
                  aria-label="全选本页漏洞"
                  checked={allPageSelected}
                  onChange={() => selection.onToggleAll(pageIds)}
                />
              </th>
            )}
            <th className="px-4 py-2.5 font-medium">严重度</th>
            <th className="px-4 py-2.5 font-medium">名称</th>
            <th className="px-4 py-2.5 font-medium">资产/IP</th>
            <th className="px-4 py-2.5 font-medium">类型</th>
            <th className="px-4 py-2.5 font-medium">状态</th>
            <th className="px-4 py-2.5 font-medium">任务</th>
            <th className="px-4 py-2.5 font-medium">时间</th>
            {hasActions && <th className="px-4 py-2.5 font-medium">操作</th>}
          </tr>
        </thead>
        <tbody>
          {items.map((f) => {
            const clickable = Boolean(actions?.onRowClick);
            const rowId = f.findingId || f.id;
            const retesting = actions?.activeRetestIds?.has(rowId) ?? false;
            const selected = selection?.selectedIds.has(rowId) ?? false;
            const handleOpen = () => actions?.onRowClick?.(f);
            const assetHints = findingAssetHints(f.assets);
            return (
              <tr
                key={f.id}
                onClick={clickable ? handleOpen : undefined}
                className={`border-b border-slate-100 last:border-0 dark:border-slate-800/60 ${
                  clickable ? 'cursor-pointer hover:bg-slate-50 dark:hover:bg-slate-800/40' : ''
                }`}
              >
                {selection && (
                  <td className="px-3 py-2.5" onClick={(e) => e.stopPropagation()}>
                    <input
                      type="checkbox"
                      aria-label={`选择漏洞 ${f.name}`}
                      checked={selected}
                      onChange={() => selection.onToggle(rowId)}
                    />
                  </td>
                )}
                <td className="px-4 py-2.5" onClick={(e) => e.stopPropagation()}>
                  {actions?.onSeverityChange ? (
                    <select
                      aria-label={`调整严重度 #${f.findingId || f.id}`}
                      value={f.severity}
                      onClick={(e) => e.stopPropagation()}
                      onChange={(e) => actions?.onSeverityChange?.(f, e.target.value)}
                      className={`rounded border-0 bg-transparent p-0 text-xs font-medium focus:outline-none ${SEVERITY_TONE[f.severity] ?? 'text-sky-600'}`}
                    >
                      {!SEVERITY_OPTIONS.some((o) => o.value === f.severity) && (
                        <option value={f.severity}>{f.severity}</option>
                      )}
                      {SEVERITY_OPTIONS.map((o) => (
                        <option key={o.value} value={o.value}>
                          {o.label}
                        </option>
                      ))}
                    </select>
                  ) : (
                    <SeverityBadge severity={f.severity} />
                  )}
                </td>
                <td className="max-w-64 px-4 py-2.5">
                  <p className="truncate font-medium" title={f.name}>
                    {f.name}
                    {retesting && (
                      <span className="ml-2 inline-flex items-center gap-0.5 rounded-full bg-emerald-500/10 px-1.5 py-0.5 text-xs text-emerald-600 dark:text-emerald-400">
                        <FlaskConical className="h-3 w-3" />
                        复测中
                      </span>
                    )}
                  </p>
                  <p className="line-clamp-2 text-xs text-slate-500 [overflow-wrap:anywhere] dark:text-slate-400" title={f.summary}>
                    {f.summary}
                  </p>
                </td>
                <td className="px-4 py-2.5">
                  {assetHints.length > 0 ? (
                    <div className="flex flex-wrap items-center gap-1">
                      {assetHints.slice(0, 2).map((h) => (
                        <code
                          key={h.value}
                          title={h.title}
                          className="max-w-40 truncate rounded bg-slate-100 px-1.5 py-0.5 font-mono text-[11px] text-slate-600 dark:bg-slate-800 dark:text-slate-300"
                        >
                          {h.value}
                        </code>
                      ))}
                      {assetHints.length > 2 && (
                        <span
                          className="text-[11px] text-slate-400"
                          title={assetHints.slice(2).map((h) => h.value).join(", ")}
                        >
                          +{assetHints.length - 2}
                        </span>
                      )}
                    </div>
                  ) : (
                    <span className="text-xs text-slate-400">—</span>
                  )}
                </td>
                <td className="px-4 py-2.5 font-mono text-xs text-slate-500 [overflow-wrap:anywhere] dark:text-slate-400">{f.vulnclass}</td>
                <td className="px-4 py-2.5 text-xs text-slate-600 dark:text-slate-300" onClick={(e) => e.stopPropagation()}>
                  {actions?.onStatusChange ? (
                    <select
                      aria-label={`调整状态 #${f.findingId || f.id}`}
                      value={f.status}
                      onClick={(e) => e.stopPropagation()}
                      onChange={(e) => actions?.onStatusChange?.(f, e.target.value)}
                      className="rounded border-0 bg-transparent p-0 text-xs focus:outline-none"
                    >
                      {!STATUS_OPTIONS.some((o) => o.value === f.status) && (
                        <option value={f.status}>{f.status}</option>
                      )}
                      {STATUS_OPTIONS.map((o) => (
                        <option key={o.value} value={o.value}>
                          {o.label}
                        </option>
                      ))}
                    </select>
                  ) : (
                    f.status
                  )}
                </td>
                <td className="px-4 py-2.5 text-xs text-slate-500 dark:text-slate-400">
                  {f.taskId ? `#${f.taskId}` : '—'}
                </td>
                <td className="px-4 py-2.5 text-xs text-slate-500 dark:text-slate-400">
                  {f.ts ? f.ts.replace('T', ' ').slice(0, 19) : '—'}
                </td>
                {hasActions && (
                  <td className="px-4 py-2.5" onClick={(e) => e.stopPropagation()}>
                    <div className="flex items-center gap-1">
                      {actions?.onRetest && (
                        <button
                          type="button"
                          aria-label={`复测 ${f.name}`}
                          title="复测"
                          onClick={() => actions?.onRetest?.(f)}
                          className="rounded p-1 text-slate-400 hover:bg-slate-100 hover:text-emerald-600 dark:hover:bg-slate-800 dark:hover:text-emerald-400"
                        >
                          <FlaskConical className="h-4 w-4" />
                        </button>
                      )}
                      {actions?.onDeepen && (
                        <button
                          type="button"
                          aria-label={`深挖 ${f.name}`}
                          title="深挖"
                          onClick={() => actions?.onDeepen?.(f)}
                          className="rounded p-1 text-slate-400 hover:bg-slate-100 hover:text-emerald-600 dark:hover:bg-slate-800 dark:hover:text-emerald-400"
                        >
                          <Search className="h-4 w-4" />
                        </button>
                      )}
                      {actions?.onChat && (
                        <button
                          type="button"
                          aria-label={`拉回对话 ${f.name}`}
                          title="拉回对话页继续测试"
                          onClick={() => actions?.onChat?.(f)}
                          className="rounded p-1 text-slate-400 hover:bg-slate-100 hover:text-violet-600 dark:hover:bg-slate-800 dark:hover:text-violet-400"
                        >
                          <MessageSquare className="h-4 w-4" />
                        </button>
                      )}
                      {clickable && (
                        <button
                          type="button"
                          aria-label={`查看详情 ${f.name}`}
                          title="详情"
                          onClick={handleOpen}
                          className="rounded p-1 text-slate-400 hover:bg-slate-100 hover:text-emerald-600 dark:hover:bg-slate-800 dark:hover:text-emerald-400"
                        >
                          <ChevronRight className="h-4 w-4" />
                        </button>
                      )}
                    </div>
                  </td>
                )}
              </tr>
            );
          })}
        </tbody>
      </ResizableTable>
    </div>
  );
}
