import { Link } from 'react-router-dom';
import { ChevronRight, ShieldAlert } from 'lucide-react';
import type { Activity } from '@/lib/types';

// 审批卡(轻展示):从活动流中的 intercept_request 事件渲染工具名/参数摘要,
// 完整审批操作(通过/拒绝/超时策略)归 /intercept/approvals 页(Task 12)。
// server intercept/intercept.go:detail = JSON {pending_id, tool, input}。

interface ApprovalInfo {
  pendingId?: string;
  tool: string;
  inputExcerpt: string;
}

function parseApproval(a: Activity): ApprovalInfo {
  let tool = '';
  let pendingId: string | undefined;
  let inputExcerpt = '';
  if (a.detail) {
    try {
      const d = JSON.parse(a.detail) as { pending_id?: unknown; tool?: unknown; input?: unknown };
      if (typeof d.tool === 'string') tool = d.tool;
      if (typeof d.pending_id === 'number' || typeof d.pending_id === 'string') pendingId = String(d.pending_id);
      if (d.input != null && typeof d.input !== 'string') {
        const text = JSON.stringify(d.input);
        inputExcerpt = text.length > 160 ? `${text.slice(0, 160)}…` : text;
      } else if (typeof d.input === 'string') {
        inputExcerpt = d.input.length > 160 ? `${d.input.slice(0, 160)}…` : d.input;
      }
    } catch {
      // detail 非 JSON → 回退 summary
    }
  }
  if (!tool) tool = a.tool || '';
  return { pendingId, tool, inputExcerpt };
}

export default function ApprovalCard({ activity }: { activity: Activity }) {
  const info = parseApproval(activity);
  return (
    <div className="ml-6 rounded-lg border border-amber-300 bg-amber-50 px-3 py-2 dark:border-amber-500/40 dark:bg-amber-500/10">
      <div className="flex items-center gap-2 text-xs font-medium text-amber-700 dark:text-amber-400">
        <ShieldAlert className="h-3.5 w-3.5 shrink-0" />
        <span>工具调用等待审批</span>
        {info.pendingId && <code className="font-mono text-[10px] text-amber-600 dark:text-amber-300">#{info.pendingId}</code>}
      </div>
      <div className="mt-1 flex min-w-0 items-center gap-2 text-sm">
        <span className="shrink-0 rounded bg-amber-100 px-1.5 py-0.5 font-mono text-xs text-amber-700 dark:bg-amber-500/20 dark:text-amber-300">
          {info.tool || '未知工具'}
        </span>
        {info.inputExcerpt && (
          <span className="min-w-0 truncate font-mono text-xs text-slate-500 dark:text-slate-400" title={info.inputExcerpt}>
            {info.inputExcerpt}
          </span>
        )}
      </div>
      <div className="mt-1.5 flex items-center gap-1 text-xs">
        <Link
          to="/intercept/approvals"
          className="inline-flex items-center gap-0.5 font-medium text-emerald-600 hover:underline dark:text-emerald-400"
        >
          前往审批
          <ChevronRight className="h-3 w-3" />
        </Link>
        <span className="text-slate-400 dark:text-slate-500">· 通过/拒绝在拦截审批页操作</span>
      </div>
    </div>
  );
}
