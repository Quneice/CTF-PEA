import { useEffect, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { ArrowLeft, Folder, Info, Loader2, RefreshCw } from 'lucide-react';
import ConfirmDialog from '@/components/common/ConfirmDialog';
import EmptyState from '@/components/common/EmptyState';
import SeverityBadge from '@/components/finding/SeverityBadge';
import Tabs from '@/components/common/Tabs';
import { renderMarkdown } from '@/lib/markdown';
import { formatDate } from '@/lib/formatters';
import type { FindingRow } from '@/stores/useFindingsStore';
import { useFindingCaseStore } from '@/stores/useFindingCaseStore';
import { useToastStore } from '@/stores/useToastStore';

// 漏洞归并 case 页(Task 14,语义对照 up:web/src/app/(main)/function/findings/case/page.tsx):
// - ?id=&context_task=:统一报告 / 成员列表(多选移出)/ 归并历史 三 tab;
// - 重生成 = POST /api/exploration/finding-case-review {case_id}(server 无 /regenerate 路由,
//   Ruling-3 按桌面 server 实际注册对接;reporter 对全组成员重跑归并整理,异步落库);
// - 继承组(context_task ≠ case.task_id)只读:隐藏重生成/移出,提示去来源任务操作。

const ACTOR_LABEL: Record<string, string> = {
  reporter: '报告 Agent',
  human: '人工',
  system: '系统',
};

const ACTION_LABEL: Record<string, string> = {
  merge: '归并',
  detach: '移出',
  member_deleted: '成员删除',
  report_updated: '报告更新',
};

function SeverityCounts({ c }: { c: { critical: number; high: number; medium: number; low: number } }) {
  const items: [string, number, string][] = [
    ['严重', c.critical, 'text-red-600 dark:text-red-400'],
    ['高危', c.high, 'text-orange-500'],
    ['中危', c.medium, 'text-amber-500'],
    ['低危', c.low, 'text-sky-500'],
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

function AlertNote({ tone = 'info', children }: { tone?: 'info' | 'warn'; children: React.ReactNode }) {
  const cls =
    tone === 'warn'
      ? 'bg-amber-50 text-amber-700 dark:bg-amber-950/40 dark:text-amber-300'
      : 'bg-sky-50 text-sky-700 dark:bg-sky-950/40 dark:text-sky-300';
  return (
    <p className={`flex items-start gap-2 rounded-lg px-3 py-2 text-xs ${cls}`}>
      <Info className="mt-0.5 h-3.5 w-3.5 shrink-0" />
      <span>{children}</span>
    </p>
  );
}

export default function FindingCasePage() {
  const [params] = useSearchParams();
  const navigate = useNavigate();
  const push = useToastStore((s) => s.push);
  const id = params.get('id') ?? '';
  const contextTask = params.get('context_task') ?? '';

  const detail = useFindingCaseStore((s) => s.detail);
  const events = useFindingCaseStore((s) => s.events);
  const members = useFindingCaseStore((s) => s.members);
  const loading = useFindingCaseStore((s) => s.loading);
  const loaded = useFindingCaseStore((s) => s.loaded);
  const error = useFindingCaseStore((s) => s.error);
  const membersLoading = useFindingCaseStore((s) => s.membersLoading);
  const removing = useFindingCaseStore((s) => s.removing);
  const regenerating = useFindingCaseStore((s) => s.regenerating);
  const load = useFindingCaseStore((s) => s.load);
  const removeMembers = useFindingCaseStore((s) => s.removeMembers);
  const regenerate = useFindingCaseStore((s) => s.regenerate);

  const [tab, setTab] = useState('report');
  const [selected, setSelected] = useState<Set<string>>(() => new Set());
  const [confirmOpen, setConfirmOpen] = useState(false);

  useEffect(() => {
    if (!id) return;
    void load(id, contextTask || undefined);
    // 上游 case 页每 5s 重拉(报告异步整理/成员变化及时可见),卸载清理
    const timer = window.setInterval(() => void load(id, contextTask || undefined), 5000);
    return () => {
      window.clearInterval(timer);
      useFindingCaseStore.getState().reset();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id, contextTask, load]);

  if (!detail) {
    return (
      <div className="flex h-full flex-col items-center justify-center gap-3 p-10 text-center">
        {loading || !loaded ? (
          <p className="flex items-center gap-2 text-sm text-slate-500 dark:text-slate-400">
            <Loader2 className="h-4 w-4 animate-spin" /> 加载中…
          </p>
        ) : (
          <EmptyState
            icon={Folder}
            title="未找到漏洞组"
            hint={error ?? `#${id}`}
            action={
              <Link
                to="/findings"
                className="rounded-md border border-slate-300 px-3 py-1.5 text-sm text-slate-600 hover:bg-slate-100 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800"
              >
                返回发现页
              </Link>
            }
          />
        )}
      </div>
    );
  }

  // 继承组只读:context_task 指定且不是该 case 的来源任务
  const readOnly = Boolean(contextTask) && contextTask !== detail.taskId;
  const stale = detail.reportVersion !== detail.version;
  const openFinding = (f: FindingRow) =>
    navigate(
      `/findings/detail?id=${encodeURIComponent(f.findingId || f.id)}${
        f.taskId ? `&context_task=${encodeURIComponent(f.taskId)}` : ''
      }`,
    );

  const toggleMember = (fid: string, on: boolean) =>
    setSelected((cur) => {
      const next = new Set(cur);
      if (on) next.add(fid);
      else next.delete(fid);
      return next;
    });

  const detachSelected = async () => {
    setConfirmOpen(false);
    const ok = await removeMembers(id, [...selected], {
      reason: '人工撤销归并',
      contextTask: contextTask || undefined,
    });
    setSelected(new Set());
    if (ok) push('已移出所选成员', 'success');
    else push(useFindingCaseStore.getState().removeError ?? '移出失败,请刷新后重试', 'error');
  };

  const onRegenerate = async () => {
    const ok = await regenerate(id, contextTask || undefined);
    if (ok) push('已排队重新整理该组,完成后报告自动更新', 'success');
    else push(useFindingCaseStore.getState().regenerateError ?? '重生成失败', 'error');
  };

  return (
    <div className="flex h-full min-h-0 min-w-0 flex-col gap-2 p-2">
      {/* 头部 */}
      <div className="flex flex-wrap items-center gap-3">
        <Link
          to={contextTask ? `/tasks/${contextTask}?tab=findings` : '/findings'}
          title="返回"
          className="rounded p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-600 dark:hover:bg-slate-800 dark:hover:text-slate-300"
        >
          <ArrowLeft className="h-4 w-4" />
        </Link>
        <h1 className="text-lg font-semibold">{detail.title || `案例 #${detail.id}`}</h1>
        <SeverityCounts c={detail} />
        <span className="text-xs text-slate-400">#{detail.id}</span>
        <button
          type="button"
          onClick={() => void load(id, contextTask || undefined)}
          title="刷新"
          className="ml-auto rounded p-1 text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800"
        >
          <RefreshCw className="h-4 w-4" />
        </button>
      </div>
      {error && <AlertNote tone="warn">{error}</AlertNote>}
      {!detail.active && <AlertNote tone="warn">该漏洞组已失效(成员被清空或已撤销)。</AlertNote>}
      {readOnly && <AlertNote>继承漏洞组只读;请在来源任务 #{detail.taskId} 中操作归并。</AlertNote>}
      <p className="text-sm text-slate-500 dark:text-slate-400" title={detail.reason}>
        归并理由:{detail.reason || '—'}
        {detail.severityReason ? ` · 评级依据:${detail.severityReason}` : ''}
      </p>

      <Tabs
        tabs={[
          { key: 'report', label: '统一报告' },
          { key: 'members', label: `成员(${detail.count})` },
          { key: 'history', label: '归并历史' },
        ]}
        active={tab}
        onChange={setTab}
      />

      {tab === 'report' && (
        <section className="rounded-xl border border-slate-200 bg-white dark:border-slate-800 dark:bg-slate-900">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 px-4 py-3 dark:border-slate-800/60">
            <h2 className="text-sm font-semibold">统一报告</h2>
            {!readOnly && detail.active && (
              <button
                type="button"
                onClick={() => void onRegenerate()}
                disabled={regenerating}
                className="inline-flex items-center gap-1 rounded-md border border-slate-300 px-2 py-1 text-xs text-slate-600 hover:bg-slate-100 disabled:opacity-50 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800"
              >
                {regenerating ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <RefreshCw className="h-3.5 w-3.5" />}
                重新生成
              </button>
            )}
          </div>
          <div className="flex flex-col gap-3 p-4">
            {stale && <AlertNote tone="warn">组成员或证据已变化,统一报告待更新;可点「重新生成」让 reporter 重跑。</AlertNote>}
            {detail.report ? (
              <div className="markdown-body text-sm">{renderMarkdown(detail.report)}</div>
            ) : (
              <p className="text-sm text-slate-500 dark:text-slate-400">
                暂无统一报告;可点「重新生成」触发 reporter 整理,或在成员页逐条查看原始报告。
              </p>
            )}
          </div>
        </section>
      )}

      {tab === 'members' && (
        <section className="overflow-hidden rounded-xl border border-slate-200 bg-white dark:border-slate-800 dark:bg-slate-900">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 px-4 py-3 dark:border-slate-800/60">
            <h2 className="text-sm font-semibold">成员列表</h2>
            {!readOnly && selected.size > 0 && (
              <button
                type="button"
                onClick={() => setConfirmOpen(true)}
                disabled={removing}
                className="rounded-md bg-red-600 px-2 py-1 text-xs text-white hover:bg-red-500 disabled:opacity-50"
              >
                移出所选({selected.size})
              </button>
            )}
          </div>
          {membersLoading && members.length === 0 ? (
            <p className="flex items-center justify-center gap-2 py-8 text-sm text-slate-400">
              <Loader2 className="h-4 w-4 animate-spin" /> 加载成员…
            </p>
          ) : members.length === 0 ? (
            <div className="p-6">
              <EmptyState title="暂无成员" hint={membersLoading ? '加载中…' : '该组没有成员'} />
            </div>
          ) : (
            <ul>
              {members.map((f) => {
                const fid = f.findingId || f.id;
                return (
                  <li
                    key={fid}
                    className="flex flex-wrap items-center gap-3 border-b border-slate-100 px-4 py-2.5 text-sm last:border-0 dark:border-slate-800/60"
                  >
                    {!readOnly && (
                      <input
                        type="checkbox"
                        aria-label={`选择成员 #${fid}`}
                        checked={selected.has(fid)}
                        onChange={(e) => toggleMember(fid, e.target.checked)}
                        className="h-4 w-4 accent-emerald-600"
                      />
                    )}
                    <SeverityBadge severity={f.severity} />
                    <button
                      type="button"
                      onClick={() => openFinding(f)}
                      className="min-w-0 flex-1 text-left"
                      title="查看漏洞详情"
                    >
                      <span className="block truncate font-medium hover:text-emerald-600 dark:hover:text-emerald-400">
                        #{fid} {f.name}
                      </span>
                      <span className="block truncate text-xs text-slate-500 dark:text-slate-400">{f.summary}</span>
                    </button>
                    <span className="shrink-0 font-mono text-xs text-slate-400">{f.vulnclass}</span>
                    <span className="shrink-0 text-xs text-slate-500 dark:text-slate-400">{formatDate(f.ts)}</span>
                  </li>
                );
              })}
            </ul>
          )}
        </section>
      )}

      {tab === 'history' && (
        <section className="rounded-xl border border-slate-200 bg-white dark:border-slate-800 dark:bg-slate-900">
          <div className="border-b border-slate-100 px-4 py-3 dark:border-slate-800/60">
            <h2 className="text-sm font-semibold">归并历史</h2>
          </div>
          <div className="flex flex-col gap-3 p-4">
            {events.length === 0 ? (
              <p className="text-sm text-slate-500 dark:text-slate-400">暂无归并记录</p>
            ) : (
              events.map((e) => (
                <div key={e.id} className="border-b border-slate-100 pb-3 text-sm last:border-0 dark:border-slate-800/60">
                  <p>
                    <span className="font-medium">{ACTOR_LABEL[e.actor] ?? e.actor}</span> ·{' '}
                    {ACTION_LABEL[e.action] ?? e.action} · <span className="tabular-nums text-slate-500">{formatDate(e.createdAt)}</span>
                  </p>
                  <p className="text-xs text-slate-500 dark:text-slate-400">
                    {e.reason}
                    {e.findingIds.length > 0 ? ` · #${e.findingIds.join(' / #')}` : ''}
                  </p>
                </div>
              ))
            )}
          </div>
        </section>
      )}

      <ConfirmDialog
        open={confirmOpen}
        title="移出成员"
        message={`将把所选 ${selected.size} 个成员从该归并组移出(保留原始漏洞记录,理由记为「人工撤销归并」)。`}
        danger
        onConfirm={() => void detachSelected()}
        onCancel={() => setConfirmOpen(false)}
      />
    </div>
  );
}
