import { Fragment, useEffect, useMemo, useState } from 'react';
import { ChevronDown, ChevronRight, ClipboardList, RefreshCw, ShieldCheck } from 'lucide-react';
import ConfirmDialog from '@/components/common/ConfirmDialog';
import DebouncedSearch from '@/components/common/DebouncedSearch';
import EmptyState from '@/components/common/EmptyState';
import Pagination from '@/components/common/Pagination';
import ResizableTable from '@/components/common/ResizableTable';
import Select from '@/components/common/Select';
import Tabs from '@/components/common/Tabs';
import { useApprovalsStore, type ApprovalDecision, type ApprovalFilter } from '@/stores/useApprovalsStore';
import { useToastStore } from '@/stores/useToastStore';
import type { InterceptHistory } from '@/lib/types';
import { formatDate } from '@/lib/formatters';
import ApprovalDetail from './ApprovalDetail';
import ExecutionReplay from './ExecutionReplay';
import { approvalStatus, decisionSource, originLabel } from './labels';

// 审批域主组件:三视图(待审批 / 审批历史 / 任务域记录)+ 行内详情展开 + 执行回放。
// 语义对照上游 web/src/components/approval-records.tsx(6997a46):
// - 上游 useSyncExternalStore 媒体查询列数适配,桌面版简化为固定列 + CSS 断点隐藏(hidden lg:table-cell)
// - 待审批队列独立于历史筛选(老请求始终可决策);决策乐观更新 + 静默重拉对齐
// - 5s 双轮询沿用上游间隔(pending + 当前列表,静默刷;store 单详情槽位 → 行展开为手风琴)
// 任务详情 intercept tab = <InterceptTab> 薄封装(传 taskId,默认任务域视图);
// 全局页 = pages/InterceptApprovalsPage(无 taskId,默认待审批视图,含筛选)。

interface ApprovalRecordsProps {
  taskId?: string;
}

type ViewKey = 'pending' | 'history' | 'task';

const STATUS_OPTIONS = [
  { value: 'pending', label: '待审批' },
  { value: 'allowed', label: '已放行' },
  { value: 'denied', label: '已拒绝' },
  { value: 'timeout', label: '已超时' },
];

const SOURCE_OPTIONS = [
  { value: 'rule', label: '规则命中' },
  { value: 'model', label: '模型判定' },
  { value: 'manual', label: '人工决策' },
  { value: 'unknown', label: '未知来源' },
];

/** 剥掉模型判定理由的 [模型] 协议前缀(非 UI 文案)。 */
function stripModelPrefix(reason: string): string {
  return reason.replace(/^\[模型\]\s*/, '');
}

interface ConfirmTarget {
  id: number;
  toolName: string;
  decision: ApprovalDecision;
}

export default function ApprovalRecords({ taskId }: ApprovalRecordsProps) {
  const pending = useApprovalsStore((s) => s.pending);
  const pendingLoading = useApprovalsStore((s) => s.pendingLoading);
  const pendingError = useApprovalsStore((s) => s.pendingError);
  const items = useApprovalsStore((s) => s.items);
  const total = useApprovalsStore((s) => s.total);
  const page = useApprovalsStore((s) => s.page);
  const pageSize = useApprovalsStore((s) => s.pageSize);
  const loading = useApprovalsStore((s) => s.loading);
  const error = useApprovalsStore((s) => s.error);
  const filter = useApprovalsStore((s) => s.filter);
  const decidingId = useApprovalsStore((s) => s.decidingId);
  const loadPending = useApprovalsStore((s) => s.loadPending);
  const loadList = useApprovalsStore((s) => s.loadList);
  const setFilter = useApprovalsStore((s) => s.setFilter);
  const setPage = useApprovalsStore((s) => s.setPage);
  const setScope = useApprovalsStore((s) => s.setScope);
  const decide = useApprovalsStore((s) => s.decide);
  const push = useToastStore((s) => s.push);

  const [view, setView] = useState<ViewKey>(taskId ? 'task' : 'pending');
  const [expandedId, setExpandedId] = useState<number | null>(null);
  const [confirm, setConfirm] = useState<ConfirmTarget | null>(null);
  const [query, setQuery] = useState('');

  // 待审批队列独立加载(角标 + 待审批视图)
  useEffect(() => {
    void loadPending();
  }, [loadPending]);

  // 5s 轮询(沿用上游 approval-records.tsx 的无条件双轮询间隔):待审批 + 当前列表
  // 一起静默刷;桌面端没有角标/SSE 补偿通道,拦截期间任务停等时操作者靠它看到新审批。
  // 静默刷保旧数据不闪空;store requestSeq 保证慢响应不覆盖新状态;卸载清理。
  useEffect(() => {
    const timer = setInterval(() => {
      void loadPending();
      void loadList({ silent: true });
    }, 5000);
    return () => clearInterval(timer);
  }, [loadPending, loadList]);

  // 视图 ↔ 列表作用域:任务域视图走 /intercept/task/{id},其余走全局 /intercept/history。
  // 进入非待审批视图必然拉一次:setScope 在域未变时短路(防重挂载冗余),此时只刷列表
  // (待审批 → 审批历史的切换就落在这一支)。
  useEffect(() => {
    if (view === 'pending') return;
    const target = view === 'task' && taskId ? taskId : null;
    if (useApprovalsStore.getState().scopeTaskId === target) {
      void loadList();
    } else {
      void setScope(target);
    }
  }, [setScope, loadList, view, taskId]);

  // 任务切换/视图切换 → 收起已展开行,搜索词跟随筛选
  useEffect(() => {
    setExpandedId(null);
  }, [view, taskId]);
  useEffect(() => {
    setQuery(filter.q ?? '');
  }, [filter.q]);

  const inTaskScope = view === 'task' && Boolean(taskId);
  // 待审批行补齐历史行上下文字段(convTitle/ruleName),详情/表格组件共用一套行类型;
  // 规则已删/纯模型判定 → ruleName 为空,规则命中 → 展示 规则 #id(上游同语义)。
  const pendingRows = useMemo<InterceptHistory[]>(
    () =>
      (taskId ? pending.filter((p) => p.taskId === taskId) : pending).map((p) => ({
        ...p,
        convTitle: '',
        convAgentKey: '',
        ruleName: p.ruleId ? `规则 #${p.ruleId}` : '',
      })),
    [pending, taskId],
  );
  const tabs = useMemo(() => {
    const list: { key: ViewKey; label: string }[] = [
      { key: 'pending', label: `待审批${pendingRows.length ? ` (${pendingRows.length})` : ''}` },
      { key: 'history', label: '审批历史' },
    ];
    if (taskId) list.push({ key: 'task', label: '任务域记录' });
    return list;
  }, [pendingRows.length, taskId]);

  const hasFilter = Boolean(filter.status || filter.decisionSource || filter.q || filter.from || filter.to);
  const totalPages = Math.max(1, Math.ceil(total / pageSize));

  const refresh = () => {
    void loadPending();
    if (view !== 'pending') void loadList();
  };

  const requestDecision = (row: InterceptHistory, decision: ApprovalDecision) => {
    setConfirm({ id: row.id, toolName: row.toolName, decision });
  };

  const onConfirm = async () => {
    if (!confirm) return;
    const ok = await decide(confirm.id, confirm.decision);
    const target = confirm;
    setConfirm(null);
    if (ok) {
      push(target.decision === 'allowed' ? `已放行 #${target.id} ${target.toolName}` : `已拒绝 #${target.id} ${target.toolName}`, 'success');
    } else {
      push(useApprovalsStore.getState().decideError ?? '审批决策失败', 'error');
    }
  };

  const clearFilter = () => {
    setQuery('');
    void setFilter({ status: undefined, decisionSource: undefined, q: undefined, from: undefined, to: undefined });
  };

  return (
    <div className="flex min-w-0 flex-col gap-4">
      {/* 头部:标题 + 待审批角标 + 刷新 */}
      <div className="flex flex-wrap items-center gap-2">
        <ClipboardList className="h-5 w-5 text-slate-400 dark:text-slate-500" />
        <h2 className="text-base font-semibold">{taskId ? `任务拦截审批(#${taskId})` : '审批记录'}</h2>
        {pendingRows.length > 0 && (
          <span className="rounded-full bg-amber-500/10 px-2 py-0.5 text-xs font-medium text-amber-600 dark:text-amber-400">
            {pendingRows.length} 条待审批
          </span>
        )}
        <button
          type="button"
          onClick={refresh}
          className="ml-auto inline-flex items-center gap-1 rounded-md border border-slate-300 px-2.5 py-1 text-xs text-slate-600 hover:bg-slate-100 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800"
        >
          <RefreshCw className="h-3.5 w-3.5" />
          刷新
        </button>
      </div>

      <Tabs tabs={tabs} active={view} onChange={(k) => setView(k as ViewKey)} />

      {pendingError && (
        <p className="text-sm text-red-500">待审批列表加载失败:{pendingError}</p>
      )}
      {error && (
        <div className="flex items-center gap-2 text-sm text-red-500">
          <span>审批记录加载失败:{error}</span>
          <button
            type="button"
            onClick={() => void loadList()}
            className="rounded border border-red-400 px-2 py-0.5 text-xs"
          >
            重试
          </button>
        </div>
      )}

      {/* 待审批视图 */}
      {view === 'pending' && (
        <div className="overflow-x-auto rounded-xl border border-slate-200 bg-white dark:border-slate-800 dark:bg-slate-900">
          {pendingLoading && pendingRows.length === 0 ? (
            <div className="py-12 text-center text-sm text-slate-500">加载中…</div>
          ) : pendingRows.length === 0 ? (
            <div className="p-6">
              <EmptyState
                icon={ShieldCheck}
                title="暂无待审批的工具调用"
                hint="Agent 触发需要人工确认的调用时会出现在这里,批准前调用不会执行。"
              />
            </div>
          ) : (
            <ResizableTable tableId="approval-pending" className="w-full text-sm">
              <thead>
                <tr className="border-b border-slate-200 text-left text-xs text-slate-500 dark:border-slate-800 dark:text-slate-400">
                  <th className="px-4 py-2.5 font-medium">#</th>
                  <th className="px-4 py-2.5 font-medium">工具</th>
                  <th className="hidden px-4 py-2.5 font-medium md:table-cell">Agent</th>
                  <th className="hidden px-4 py-2.5 font-medium lg:table-cell">关联</th>
                  <th className="px-4 py-2.5 font-medium">判定理由</th>
                  <th className="hidden px-4 py-2.5 font-medium lg:table-cell">申请时间</th>
                  <th className="px-4 py-2.5 text-right font-medium">操作</th>
                </tr>
              </thead>
              <tbody>
                {pendingRows.map((row) => (
                  <PendingRow
                    key={row.id}
                    row={row}
                    busy={decidingId != null}
                    onDecide={(d) => requestDecision(row, d)}
                    expanded={expandedId === row.id}
                    onToggle={() => setExpandedId(expandedId === row.id ? null : row.id)}
                  />
                ))}
              </tbody>
            </ResizableTable>
          )}
        </div>
      )}

      {/* 历史 / 任务域视图 */}
      {view !== 'pending' && (
        <>
          {/* 筛选条(工具/来源/状态/时间 + 搜索) */}
          <div className="flex flex-wrap items-center gap-2">
            <div className="w-full sm:w-72">
              <DebouncedSearch
                value={query}
                onChange={setQuery}
                onSearch={(v) => void setFilter({ q: v || undefined })}
                placeholder="搜索工具/任务/理由,#编号精确查询"
              />
            </div>
            <div className="w-32">
              <Select
                value={filter.status ?? ''}
                onChange={(v) => void setFilter({ status: (v || undefined) as ApprovalFilter['status'] })}
                options={STATUS_OPTIONS}
                placeholder="全部状态"
              />
            </div>
            <div className="w-32">
              <Select
                value={filter.decisionSource ?? ''}
                onChange={(v) => void setFilter({ decisionSource: (v || undefined) as ApprovalFilter['decisionSource'] })}
                options={SOURCE_OPTIONS}
                placeholder="全部来源"
              />
            </div>
            <input
              type="date"
              aria-label="申请起始日期"
              className="input w-40"
              value={filter.from ?? ''}
              onChange={(e) => void setFilter({ from: e.target.value || undefined })}
            />
            <input
              type="date"
              aria-label="申请截止日期"
              className="input w-40"
              value={filter.to ?? ''}
              onChange={(e) => void setFilter({ to: e.target.value || undefined })}
            />
            {hasFilter && (
              <button
                type="button"
                onClick={clearFilter}
                className="rounded-md border border-slate-300 px-2.5 py-1.5 text-xs text-slate-600 hover:bg-slate-100 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800"
              >
                清除筛选
              </button>
            )}
          </div>

          <div className="overflow-x-auto rounded-xl border border-slate-200 bg-white dark:border-slate-800 dark:bg-slate-900">
            {loading && items.length === 0 ? (
              <div className="py-12 text-center text-sm text-slate-500">加载中…</div>
            ) : items.length === 0 ? (
              error ? null : (
                <div className="p-6">
                  <EmptyState
                    icon={ClipboardList}
                    title={hasFilter ? '当前筛选暂无审批记录' : '暂无审批记录'}
                    hint={hasFilter ? '请调整筛选条件或清除筛选。' : inTaskScope ? '本任务还没有触发过拦截审批。' : 'Agent 触发拦截审批后会在这里留档。'}
                  />
                </div>
              )
            ) : (
              <ResizableTable tableId="approval-history" className="w-full text-sm">
                <thead>
                  <tr className="border-b border-slate-200 text-left text-xs text-slate-500 dark:border-slate-800 dark:text-slate-400">
                    <th className="w-8 px-2 py-2.5" />
                    <th className="px-4 py-2.5 font-medium">#</th>
                    <th className="px-4 py-2.5 font-medium">工具</th>
                    <th className="hidden px-4 py-2.5 font-medium lg:table-cell">判定依据</th>
                    <th className="hidden px-4 py-2.5 font-medium md:table-cell">关联</th>
                    <th className="px-4 py-2.5 font-medium">状态</th>
                    <th className="hidden px-4 py-2.5 font-medium lg:table-cell">申请时间</th>
                    <th className="hidden px-4 py-2.5 font-medium xl:table-cell">决策时间</th>
                  </tr>
                </thead>
                <tbody>
                  {items.map((row) => {
                    const expanded = expandedId === row.id;
                    return (
                      <Fragment key={row.id}>
                        <tr
                          onClick={() => setExpandedId(expanded ? null : row.id)}
                          className={`cursor-pointer border-b border-slate-100 last:border-0 dark:border-slate-800/60 ${
                            expanded ? 'bg-emerald-500/5' : 'hover:bg-slate-50 dark:hover:bg-slate-800/50'
                          }`}
                        >
                          <td className="px-2 py-2.5 text-slate-400 dark:text-slate-500">
                            {expanded ? <ChevronDown className="h-4 w-4" /> : <ChevronRight className="h-4 w-4" />}
                          </td>
                          <td className="px-4 py-2.5 text-xs text-slate-500 dark:text-slate-400">{row.id}</td>
                          <td className="px-4 py-2.5">
                            <code className="block font-mono text-xs [overflow-wrap:anywhere]">{row.toolName}</code>
                          </td>
                          <td className="hidden px-4 py-2.5 lg:table-cell">
                            <span className="block text-xs [overflow-wrap:anywhere]">{decisionSource(row)}</span>
                            <span className="block text-xs [overflow-wrap:anywhere] text-slate-400 dark:text-slate-500" title={row.reason}>
                              {stripModelPrefix(row.reason) || '—'}
                            </span>
                          </td>
                          <td className="hidden px-4 py-2.5 lg:table-cell">
                            <span className="block text-xs [overflow-wrap:anywhere] text-slate-500 dark:text-slate-400" title={originLabel(row)}>
                              {originLabel(row)}
                            </span>
                          </td>
                          <td className="px-4 py-2.5">
                            <span className={`rounded-full px-2 py-0.5 text-xs font-medium ${approvalStatus(row.status).cls}`}>
                              {approvalStatus(row.status).label}
                            </span>
                          </td>
                          <td className="hidden whitespace-nowrap px-4 py-2.5 text-xs text-slate-500 lg:table-cell dark:text-slate-400">
                            {formatDate(row.createdAt)}
                          </td>
                          <td className="hidden whitespace-nowrap px-4 py-2.5 text-xs text-slate-500 xl:table-cell dark:text-slate-400">
                            {row.decidedAt ? formatDate(row.decidedAt) : '—'}
                          </td>
                        </tr>
                        {expanded && (
                          <tr className="border-b border-slate-100 last:border-0 dark:border-slate-800/60">
                            <td colSpan={8} className="p-0">
                              <ApprovalDetail
                                row={row}
                                deciding={decidingId != null}
                                onDecide={row.status === 'pending' ? (d) => requestDecision(row, d) : undefined}
                              />
                              <div className="px-4 pb-4">
                                <ExecutionReplay approvalId={row.id} conversationId={row.conversationId ?? null} />
                              </div>
                            </td>
                          </tr>
                        )}
                      </Fragment>
                    );
                  })}
                </tbody>
              </ResizableTable>
            )}
            {(items.length > 0 || page > 1) && (
              <div className="border-t border-slate-200 px-4 py-2.5 dark:border-slate-800">
                <Pagination page={page} totalPages={totalPages} onPage={(p) => void setPage(p)} total={total} />
              </div>
            )}
          </div>
        </>
      )}

      {/* 决策二次确认(敏感操作) */}
      <ConfirmDialog
        open={confirm != null}
        title={confirm?.decision === 'allowed' ? '确认放行工具调用' : '确认拒绝工具调用'}
        message={
          confirm
            ? confirm.decision === 'allowed'
              ? `放行后 Agent 将立即执行 #${confirm.id} ${confirm.toolName} 的这次调用,请确认参数无风险。`
              : `拒绝后 Agent 将收到 #${confirm.id} ${confirm.toolName} 被拦截的提示,该调用不会执行。`
            : ''
        }
        danger={confirm?.decision === 'denied'}
        onConfirm={() => void onConfirm()}
        onCancel={() => setConfirm(null)}
      />
    </div>
  );
}

/** 待审批行:理由 + 放行/拒绝操作(操作走 ConfirmDialog 二次确认)。 */
function PendingRow({
  row,
  busy,
  onDecide,
  expanded,
  onToggle,
}: {
  row: InterceptHistory;
  busy: boolean;
  onDecide: (decision: ApprovalDecision) => void;
  expanded: boolean;
  onToggle: () => void;
}) {
  return (
    <>
      <tr
        onClick={onToggle}
        className={`cursor-pointer border-b border-slate-100 last:border-0 dark:border-slate-800/60 ${
          expanded ? 'bg-emerald-500/5' : 'hover:bg-slate-50 dark:hover:bg-slate-800/50'
        }`}
      >
        <td className="px-4 py-2.5 text-xs text-slate-500 dark:text-slate-400">{row.id}</td>
        <td className="px-4 py-2.5">
          <code className="block font-mono text-xs [overflow-wrap:anywhere]">{row.toolName}</code>
        </td>
        <td className="hidden px-4 py-2.5 text-xs text-slate-500 md:table-cell dark:text-slate-400">{row.agentName || '—'}</td>
        <td className="hidden px-4 py-2.5 text-xs text-slate-500 lg:table-cell dark:text-slate-400">
          {originLabel(row)}
          {row.convTitle ? ` · ${row.convTitle}` : ''}
        </td>
        <td className="px-4 py-2.5">
          <span className="block text-xs [overflow-wrap:anywhere] text-slate-500 dark:text-slate-400" title={row.reason}>
            {decisionSource(row)} · {stripModelPrefix(row.reason) || '—'}
          </span>
        </td>
        <td className="hidden whitespace-nowrap px-4 py-2.5 text-xs text-slate-500 lg:table-cell dark:text-slate-400">
          {formatDate(row.createdAt)}
        </td>
        <td className="px-4 py-2.5 text-right">
          <div
            className="inline-flex gap-1.5"
            onClick={(e) => e.stopPropagation()}
            role="group"
            aria-label={`审批 #${row.id} ${row.toolName}`}
          >
            <button
              type="button"
              disabled={busy}
              onClick={() => onDecide('allowed')}
              className="rounded-md bg-emerald-600 px-2.5 py-1 text-xs text-white hover:bg-emerald-500 disabled:cursor-not-allowed disabled:opacity-50"
            >
              放行
            </button>
            <button
              type="button"
              disabled={busy}
              onClick={() => onDecide('denied')}
              className="rounded-md bg-red-600 px-2.5 py-1 text-xs text-white hover:bg-red-500 disabled:cursor-not-allowed disabled:opacity-50"
            >
              拒绝
            </button>
          </div>
        </td>
      </tr>
      {expanded && (
        <tr className="border-b border-slate-100 last:border-0 dark:border-slate-800/60">
          <td colSpan={7} className="p-0">
            <ApprovalDetail row={row} deciding={busy} onDecide={onDecide} />
            <div className="px-4 pb-4">
              <ExecutionReplay approvalId={row.id} conversationId={row.conversationId ?? null} />
            </div>
          </td>
        </tr>
      )}
    </>
  );
}
