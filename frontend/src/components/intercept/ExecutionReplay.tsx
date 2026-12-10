import { useEffect } from 'react';
import { CircleX, Loader2, RotateCw, Terminal } from 'lucide-react';
import CodeBlock from '@/components/common/CodeBlock';
import { useApprovalsStore } from '@/stores/useApprovalsStore';
import type { Activity } from '@/lib/types';
import { formatDate } from '@/lib/formatters';

// 执行回放:审批记录关联的原始工具调用 + 配对结果,逐条渲染消息序列。
// GET /api/intercept/history/{id}/execution?conversation=(server 只回 exact 关联的
// tool_use/tool_result 两条;409=无法唯一关联,410=任务/会话已删除——错误信息直接展示)。

interface ExecutionReplayProps {
  approvalId: number;
  /** 审批关联会话(server 用于已删会话的精确定位报错) */
  conversationId?: number | null;
}

const KIND_LABELS: Record<string, string> = {
  tool_use: '工具调用',
  tool_result: '执行结果',
  text: '文本输出',
  thinking: '思考过程',
  result: '轮次结果',
  user: '用户消息',
};

function kindBadge(kind: string, isError?: boolean): { label: string; cls: string } {
  if (isError) return { label: KIND_LABELS[kind] ?? kind, cls: 'bg-red-500/10 text-red-600 dark:text-red-400' };
  if (kind === 'tool_result') {
    return { label: KIND_LABELS[kind], cls: 'bg-sky-500/10 text-sky-600 dark:text-sky-400' };
  }
  return { label: KIND_LABELS[kind] ?? kind, cls: 'bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-300' };
}

/** 单条活动:worker/时间头 + 摘要 + 明细(JSON 时美化)。 */
function ReplayItem({ a }: { a: Activity }) {
  const badge = kindBadge(a.kind, a.isError);
  const detailIsJson = /^[{[]/.test((a.detail ?? '').trimStart());
  return (
    <div
      className={`rounded-lg border px-3 py-2.5 ${
        a.isError
          ? 'border-red-300 bg-red-50/60 dark:border-red-500/40 dark:bg-red-500/5'
          : 'border-slate-200 bg-white dark:border-slate-800 dark:bg-slate-900'
      }`}
    >
      <div className="flex flex-wrap items-center gap-2 text-xs">
        <span className={`rounded px-1.5 py-0.5 font-medium ${badge.cls}`}>{badge.label}</span>
        <code className="font-mono text-slate-500 dark:text-slate-400">{a.tool || a.worker || '—'}</code>
        <span className="ml-auto text-slate-400 dark:text-slate-500">#{a.seq} · {formatDate(a.ts)}</span>
      </div>
      <p className="mt-1.5 break-words text-sm text-slate-700 dark:text-slate-200">{a.summary || '(无摘要)'}</p>
      {a.detail && <div className="mt-2"><CodeBlock code={a.detail} language={detailIsJson ? 'json' : 'text'} maxHeight="16rem" /></div>}
    </div>
  );
}

export default function ExecutionReplay({ approvalId, conversationId }: ExecutionReplayProps) {
  const execution = useApprovalsStore((s) => s.execution);
  const executionId = useApprovalsStore((s) => s.executionId);
  const executionLoading = useApprovalsStore((s) => s.executionLoading);
  const executionError = useApprovalsStore((s) => s.executionError);
  const loadExecution = useApprovalsStore((s) => s.loadExecution);

  useEffect(() => {
    void loadExecution(approvalId, conversationId ?? null);
  }, [loadExecution, approvalId, conversationId]);

  // 全局单槽状态按 id 收窄(与 ApprovalDetail 的 detailId 同模式):展开行/轮询
  // 切换目标时,别的审批的 loading/错误不落到本面板。
  const mine = executionId === approvalId ? execution : null;
  const loading = executionLoading && executionId === approvalId;
  const error = executionId === approvalId ? executionError : null;

  return (
    <section
      aria-label={`审批 #${approvalId} 执行回放`}
      className="rounded-lg border border-slate-200 dark:border-slate-800"
    >
      <div className="flex flex-wrap items-center gap-2 border-b border-slate-200 px-3 py-2 dark:border-slate-800">
        <Terminal className="h-4 w-4 text-slate-400 dark:text-slate-500" />
        <span className="text-sm font-medium">执行回放</span>
        {mine && (
          <span className="text-xs text-slate-400 dark:text-slate-500">
            {mine.session ? `会话 ${mine.session}` : mine.taskId ? `任务 #${mine.taskId}` : ''}
            {mine.seq ? ` · 调用序号 #${mine.seq}` : ''}
          </span>
        )}
        {error && (
          <button
            type="button"
            onClick={() => void loadExecution(approvalId, conversationId ?? null)}
            className="ml-auto inline-flex items-center gap-1 rounded border border-slate-300 px-2 py-0.5 text-xs text-slate-500 hover:bg-slate-100 dark:border-slate-600 dark:text-slate-400 dark:hover:bg-slate-800"
          >
            <RotateCw className="h-3 w-3" />
            重试
          </button>
        )}
      </div>
      <div className="p-3">
        {loading && (
          <div className="flex items-center gap-2 py-3 text-xs text-slate-400 dark:text-slate-500">
            <Loader2 className="h-3.5 w-3.5 animate-spin" />
            加载执行回放…
          </div>
        )}
        {!loading && error && (
          <div className="flex items-center gap-2 py-1 text-xs text-red-500">
            <CircleX className="h-3.5 w-3.5 shrink-0" />
            {error}
          </div>
        )}
        {!loading && !error && mine && mine.items.length === 0 && (
          <p className="py-2 text-sm text-slate-500 dark:text-slate-400">没有可回放的执行记录。</p>
        )}
        {!loading && !error && mine && mine.items.length > 0 && (
          <div className="flex flex-col gap-2">
            {mine.items.map((a) => (
              <ReplayItem key={`${a.seq}-${a.kind}`} a={a} />
            ))}
          </div>
        )}
      </div>
    </section>
  );
}
