import SeverityBadge from '@/components/finding/SeverityBadge';
import { FINDING_STATUSES, findingAssetHints } from '@/stores/findingDto';
import { useFindingDetailStore } from '@/stores/useFindingDetailStore';
import { useTaskDetailStore } from '@/stores/useTaskDetailStore';
import { useToastStore } from '@/stores/useToastStore';

// 发现 tab:Phase 1 只读列表(2026-11 Phase2 Task4 挂到 tabRegistry)。
// 2026-11-29 补行内处置状态调整:有独立记录(finding_id)的行渲染状态下拉,
// PATCH /api/exploration/findings/{id} 走 useFindingDetailStore.patch(与详情页同链路),
// 成功后就地更新 useTaskDetailStore;继承行只读(继承漏洞组不可改,与详情页一致);
// 无独立记录的节点保持纯文本(server 约定 not editable)。

const STATUS_LABEL: Record<string, string> = Object.fromEntries(
  FINDING_STATUSES.map((s) => [s.value, s.label]),
);

export default function FindingsTab() {
  const findings = useTaskDetailStore((s) => s.findings);
  const currentSession = useTaskDetailStore((s) => s.currentSession);
  const updateFindingStatus = useTaskDetailStore((s) => s.updateFindingStatus);
  const patch = useFindingDetailStore((s) => s.patch);
  const push = useToastStore((s) => s.push);

  const handleStatus = async (nodeId: string, findingId: string, status: string) => {
    if (!findingId) return;
    const updated = await patch(findingId, { status });
    if (updated) {
      updateFindingStatus(nodeId, status);
      push(`已标记为「${STATUS_LABEL[status] ?? status}」`, 'success');
    } else {
      push('状态调整失败', 'error');
    }
  };

  if (findings.length === 0) {
    return (
      <div className="py-16 text-center text-sm text-slate-500">
        还没有漏洞发现。任务推进后,Worker 确认的漏洞会出现在这里。
      </div>
    );
  }
  return (
    <ul className="divide-y divide-slate-200 rounded-xl border border-slate-200 bg-white dark:divide-slate-800 dark:border-slate-800 dark:bg-slate-900">
      {findings.map((f) => {
        const assetHints = findingAssetHints(f.assets);
        return (
        <li key={f.id} className="px-4 py-3">
          <div className="flex items-center justify-between gap-3">
            <span className="truncate text-sm font-medium">{f.name}</span>
            <div className="flex shrink-0 items-center gap-2">
              <SeverityBadge severity={f.severity} />
              {f.findingId ? (
                <select
                  aria-label={`调整状态 ${f.name}`}
                  value={f.status}
                  disabled={f.inherited}
                  title={f.inherited ? '继承的漏洞记录为只读' : undefined}
                  onChange={(e) => void handleStatus(f.id, f.findingId, e.target.value)}
                  className="rounded border border-slate-300 bg-transparent px-1.5 py-0.5 text-xs text-slate-600 outline-none focus:border-emerald-500 disabled:cursor-not-allowed disabled:opacity-60 dark:border-slate-700 dark:text-slate-300"
                >
                  {!FINDING_STATUSES.some((o) => o.value === f.status) && (
                    <option value={f.status}>{STATUS_LABEL[f.status] ?? f.status}</option>
                  )}
                  {FINDING_STATUSES.map((o) => (
                    <option key={o.value} value={o.value}>
                      {o.label}
                    </option>
                  ))}
                </select>
              ) : (
                <span className="text-xs text-slate-600 dark:text-slate-300">
                  {STATUS_LABEL[f.status] ?? f.status}
                </span>
              )}
            </div>
          </div>
          <p className="mt-1 line-clamp-2 text-xs text-slate-500 dark:text-slate-400">{f.summary}</p>
          {assetHints.length > 0 && (
            <div className="mt-1 flex flex-wrap items-center gap-1 text-xs">
              <span className="text-slate-400">资产</span>
              {assetHints.slice(0, 4).map((h) => (
                <code
                  key={h.value}
                  title={h.title}
                  className="max-w-48 truncate rounded bg-slate-100 px-1.5 py-0.5 font-mono text-[11px] text-slate-600 dark:bg-slate-800 dark:text-slate-300"
                >
                  {h.value}
                </code>
              ))}
              {assetHints.length > 4 && (
                <span className="text-slate-400" title={assetHints.slice(4).map((h) => h.value).join(", ")}>
                  +{assetHints.length - 4}
                </span>
              )}
            </div>
          )}
          <p className="mt-1 text-xs text-slate-400">
            {f.vulnclass} · {STATUS_LABEL[f.status] ?? f.status}
            {currentSession > 0 && ` · 分段 #${currentSession}`}
          </p>
        </li>
        );
      })}
    </ul>
  );
}
