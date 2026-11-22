import { useEffect } from 'react';
import { Bot, CircleX, Loader2, ShieldAlert, User } from 'lucide-react';
import CodeBlock from '@/components/common/CodeBlock';
import { useApprovalsStore, type ApprovalDecision } from '@/stores/useApprovalsStore';
import type { InterceptHistory } from '@/lib/types';
import { formatDate } from '@/lib/formatters';
import { ACTION_LABELS, EXECUTION_LABELS, approvalStatus, decisionSource, originLabel } from './labels';

// 审批详情展开:工具参数 / 审批元信息 / 审查快照(audit)。
// 结构参考 README「审批记录详情」沿用 AegisHook CallDetail 的分区语义 +
// 上游 approval-records.tsx ApprovalDetail(6997a46),桌面版省略侧问工作区与
// 模型审查输入的结构化分区(model_input 形状随版本演进,按原始 JSON 折叠展示)。
// 详情数据 GET /api/intercept/history/{id} 由 useApprovalsStore.openDetail 承载
// (store 单详情槽位 → 列表行展开为手风琴,同一时刻只展开一行)。

interface ApprovalDetailProps {
  row: InterceptHistory;
  /** 提供时且行仍为 pending → 显示批准/拒绝操作(由调用方接 ConfirmDialog) */
  onDecide?: (decision: ApprovalDecision) => void;
  deciding?: boolean;
}

/** 模型判定理由带 [模型] 前缀,展示时剥掉(协议前缀,非 UI 文案)。 */
function stripModelPrefix(reason: string): string {
  return reason.replace(/^\[模型\]\s*/, '');
}

function MetaItem({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <>
      <dt className="text-slate-400 dark:text-slate-500">{label}</dt>
      <dd className="min-w-0 break-words text-slate-600 dark:text-slate-300">{children}</dd>
    </>
  );
}

export default function ApprovalDetail({ row, onDecide, deciding }: ApprovalDetailProps) {
  const detail = useApprovalsStore((s) => (s.detailId === row.id ? s.detail : null));
  const detailLoading = useApprovalsStore((s) => s.detailLoading);
  const detailError = useApprovalsStore((s) => (s.detailId === row.id ? s.detailError : null));
  const openDetail = useApprovalsStore((s) => s.openDetail);

  // 行状态变化(决策/刷新)→ 详情重取,保持与列表一致
  useEffect(() => {
    void openDetail(row.id);
  }, [openDetail, row.id, row.status]);

  // 条件轮询(上游同语义):仅 pending 或已放行但执行结果未回(awaiting_result)时
  // 5s 自续拉详情;终态(已拒绝/超时/执行完成)不再续。
  useEffect(() => {
    const status = detail?.status ?? row.status;
    const awaiting = detail?.audit?.executionStatus === 'awaiting_result';
    if (status !== 'pending' && !awaiting) return;
    const timer = setTimeout(() => void openDetail(row.id), 5000);
    return () => clearTimeout(timer);
  }, [openDetail, row.id, detail, row.status]);

  // 行数据权威,详情懒加载追上后再展示快照字段
  const audit = detail?.audit ?? null;
  const executed = row.status !== 'pending';
  const source = decisionSource(row);
  const command = typeof row.toolInput?.command === 'string' ? row.toolInput.command : '';

  return (
    <div className="flex flex-col gap-3 border-t border-slate-200 bg-slate-50/60 px-4 py-4 dark:border-slate-800 dark:bg-slate-800/30">
      {/* 基本行 */}
      <div className="flex flex-wrap items-center gap-2">
        <span className={`rounded-full px-2 py-0.5 text-xs font-medium ${approvalStatus(row.status).cls}`}>
          {approvalStatus(row.status).label}
        </span>
        <span className="rounded-full bg-slate-100 px-2 py-0.5 text-xs text-slate-600 dark:bg-slate-800 dark:text-slate-300">
          {source}
        </span>
        <code className="font-mono text-xs text-slate-500 dark:text-slate-400">#{row.id} · {row.toolName}</code>
        <span className="text-xs text-slate-400 dark:text-slate-500">
          {originLabel(row)}
          {row.convTitle ? ` · ${row.convTitle}` : ''}
          {row.ruleName ? ` · 规则 ${row.ruleName}` : ''}
        </span>
      </div>

      <div className="grid gap-4 lg:grid-cols-2">
        {/* 左:工具参数 */}
        <div className="min-w-0">
          <h4 className="mb-1.5 text-xs font-medium text-slate-400 dark:text-slate-500">工具参数({row.agentName || '未知 Agent'})</h4>
          <CodeBlock code={JSON.stringify(row.toolInput ?? {}, null, 2)} language="json" maxHeight="20rem" />
          {command && (
            <p className="mt-1.5 break-all font-mono text-xs text-slate-500 dark:text-slate-400">$ {command}</p>
          )}
        </div>

        {/* 右:审批元信息 */}
        <div className="min-w-0">
          <h4 className="mb-1.5 text-xs font-medium text-slate-400 dark:text-slate-500">
            {executed ? '审批信息' : '等待审批'}
          </h4>
          <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-1.5 text-xs">
            <MetaItem label="判定理由">{stripModelPrefix(row.reason) || '—'}</MetaItem>
            {detail?.audit?.decisionReason && <MetaItem label="决策备注">{detail.audit.decisionReason}</MetaItem>}
            {detail?.audit?.effectiveAction && (
              <MetaItem label="生效动作">{ACTION_LABELS[detail.audit.effectiveAction] ?? detail.audit.effectiveAction}</MetaItem>
            )}
            <MetaItem label="申请时间">{formatDate(row.createdAt)}</MetaItem>
            <MetaItem label="决策时间">{row.decidedAt ? formatDate(row.decidedAt) : '—'}</MetaItem>
            <MetaItem label="执行状态">
              {row.status === 'pending'
                ? '尚未开始'
                : detail?.audit
                  ? EXECUTION_LABELS[detail.audit.executionStatus] ?? detail.audit.executionStatus
                  : '加载中…'}
            </MetaItem>
          </dl>

          {/* 决策操作(敏感操作,二次确认由调用方 ConfirmDialog 承担) */}
          {row.status === 'pending' && onDecide && (
            <div className="mt-3 flex flex-wrap gap-2">
              <button
                type="button"
                disabled={deciding}
                onClick={() => onDecide('allowed')}
                className="rounded-md bg-emerald-600 px-3 py-1.5 text-sm text-white hover:bg-emerald-500 disabled:cursor-not-allowed disabled:opacity-50"
              >
                放行
              </button>
              <button
                type="button"
                disabled={deciding}
                onClick={() => onDecide('denied')}
                className="rounded-md bg-red-600 px-3 py-1.5 text-sm text-white hover:bg-red-500 disabled:cursor-not-allowed disabled:opacity-50"
              >
                拒绝
              </button>
            </div>
          )}
        </div>
      </div>

      {/* 详情加载态 / 错误 */}
      {detailLoading && !detail && (
        <div className="flex items-center gap-2 text-xs text-slate-400 dark:text-slate-500">
          <Loader2 className="h-3.5 w-3.5 animate-spin" />
          加载审批详情…
        </div>
      )}
      {detailError && (
        <div className="flex flex-wrap items-center gap-2 text-xs text-red-500">
          <CircleX className="h-3.5 w-3.5" />
          审批详情加载失败:{detailError}
          <button
            type="button"
            onClick={() => void openDetail(row.id)}
            className="rounded border border-slate-300 px-2 py-0.5 text-slate-500 hover:bg-slate-100 dark:border-slate-600 dark:text-slate-400 dark:hover:bg-slate-800"
          >
            重试
          </button>
        </div>
      )}

      {/* 审查快照(捕获于审批发生时) */}
      {audit && (
        <details className="rounded-lg border border-slate-200 dark:border-slate-800">
          <summary className="cursor-pointer select-none px-3 py-2 text-xs font-medium text-slate-500 hover:text-slate-700 dark:text-slate-400 dark:hover:text-slate-200">
            审查快照(捕获于 {formatDate(audit.capturedAt)})
          </summary>
          <div className="flex flex-col gap-3 border-t border-slate-200 px-3 py-3 dark:border-slate-800">
            {audit.correlation !== 'exact' && (
              <div className="flex items-start gap-2 rounded-md border border-amber-300 bg-amber-50 px-3 py-2 text-xs text-amber-700 dark:border-amber-500/40 dark:bg-amber-500/10 dark:text-amber-400">
                <ShieldAlert className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                {audit.correlation === 'ambiguous'
                  ? '该记录与多个调用匹配,执行回放不可用。'
                  : '该记录没有精确关联的原始调用,执行回放不可用。'}
              </div>
            )}
            <div>
              <h5 className="mb-1 text-xs font-medium text-slate-400 dark:text-slate-500">
                初始判定:{ACTION_LABELS[audit.initialAction] ?? audit.initialAction}
                {audit.modelFallback ? '(模型兜底)' : ''}
              </h5>
              <p className="break-words text-xs text-slate-600 dark:text-slate-300">
                {stripModelPrefix(audit.initialReason) || '—'}
              </p>
            </div>
            <div>
              <h5 className="mb-1 text-xs font-medium text-slate-400 dark:text-slate-500">执行结果</h5>
              <CodeBlock
                code={audit.output ?? (audit.executionStatus === 'not_executed' ? '(未执行——调用已被拦截)' : '(暂无输出)')}
                maxHeight="16rem"
              />
              {audit.outputTruncated && <p className="mt-1 text-xs text-slate-400 dark:text-slate-500">输出过长已截断。</p>}
            </div>
            {(audit.userMessage || (audit.context?.length ?? 0) > 0) && (
              <div>
                <h5 className="mb-1.5 flex items-center gap-1 text-xs font-medium text-slate-400 dark:text-slate-500">
                  <User className="h-3 w-3" />
                  审批时的会话背景
                </h5>
                <div className="flex flex-col gap-2">
                  {audit.userMessage && <CodeBlock code={audit.userMessage} maxHeight="12rem" />}
                  {audit.context?.map((entry, i) => (
                    <CodeBlock
                      key={`${entry.kind}-${entry.toolUseId || i}`}
                      code={entry.text}
                      maxHeight="12rem"
                    />
                  ))}
                  {audit.contextTruncated && <p className="text-xs text-slate-400 dark:text-slate-500">上下文过长已截断。</p>}
                </div>
              </div>
            )}
            {audit.modelInput && (
              <div>
                <h5 className="mb-1 flex items-center gap-1 text-xs font-medium text-slate-400 dark:text-slate-500">
                  <Bot className="h-3 w-3" />
                  模型审查输入(原始 JSON)
                </h5>
                <CodeBlock code={JSON.stringify(audit.modelInput, null, 2)} language="json" maxHeight="20rem" />
              </div>
            )}
            {!audit.modelInput && audit.modelInputDigest && (
              <p className="text-xs text-slate-400 dark:text-slate-500">
                模型审查输入快照未留存(摘要 {audit.modelInputDigest})。
              </p>
            )}
            <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-1 text-xs [overflow-wrap:anywhere]">
              <MetaItem label="调用 ID">{audit.toolUseId || '—'}</MetaItem>
              <MetaItem label="输入摘要">{audit.inputDigest || '—'}</MetaItem>
              {audit.configDigest && <MetaItem label="配置摘要">{audit.configDigest}</MetaItem>}
              {audit.profileId ? <MetaItem label="LLM 配置">#{audit.profileId}</MetaItem> : null}
              {audit.executionEndedAt && <MetaItem label="执行结束">{formatDate(audit.executionEndedAt)}</MetaItem>}
            </dl>
          </div>
        </details>
      )}
    </div>
  );
}
