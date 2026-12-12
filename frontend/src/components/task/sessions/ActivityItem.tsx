import { AlertTriangle, Bot, Brain, ChevronDown, Cog, FileText, Gauge } from 'lucide-react';
import type { LucideIcon } from 'lucide-react';
import { renderMarkdown } from '@/lib/markdown';
import type { Activity } from '@/lib/types';
import ApprovalCard from './ApprovalCard';

// 单条活动渲染(语义对照 up:transcript.tsx,桌面版单层收敛):
// user/intent → 右侧气泡;tool_use/tool_result → 工具行(可展开详情);
// thinking → 折叠块;result → 结果卡;usage → token 行;intercept_request → 审批卡;
// 其余按正文渲染。detail 走 Markdown(.markdown-body 样式见 index.css)。

function fmtTime(ts: string): string {
  if (!ts) return '';
  const t = new Date(ts);
  if (Number.isNaN(t.getTime())) return '';
  const p = (n: number) => String(n).padStart(2, '0');
  return `${p(t.getHours())}:${p(t.getMinutes())}:${p(t.getSeconds())}`;
}

function workerLabel(worker: string): string {
  if (worker === 'mainagent') return '主 Agent';
  if (worker === 'planner') return '计划';
  if (worker === 'system') return '系统';
  return worker;
}

/** 右侧气泡:用户消息与 worker 会话的意图目标。 */
function UserBubble({ summary, synthetic }: { summary: string; synthetic?: boolean }) {
  return (
    <div className="flex justify-end">
      <div
        className={`max-w-[80%] rounded-xl px-3 py-2 text-sm ${
          synthetic
            ? 'border border-blue-300 bg-blue-50 text-blue-900 dark:border-blue-500/40 dark:bg-blue-500/10 dark:text-blue-200'
            : 'bg-emerald-600 text-white'
        }`}
      >
        {synthetic ? (
          <div className="markdown-body" data-kind="intent">
            {renderMarkdown(summary)}
          </div>
        ) : (
          <pre className="whitespace-pre-wrap break-words font-sans">{summary}</pre>
        )}
      </div>
    </div>
  );
}

/** 工具行:tool_use/tool_result,summary 一行,有 detail 时可展开。 */
function ToolRow({ a }: { a: Activity }) {
  const Icon: LucideIcon = a.kind === 'tool_result' ? FileText : Cog;
  const hasDetail = !!a.detail;
  return (
    <details className="group/tool ml-6 text-xs">
      <summary className="flex cursor-pointer list-none items-center gap-2 text-slate-500 dark:text-slate-400">
        <Icon className="h-3.5 w-3.5 shrink-0" />
        <span className="shrink-0 rounded bg-slate-100 px-1.5 py-0.5 font-mono dark:bg-slate-800">{a.tool || a.kind}</span>
        <span className="min-w-0 flex-1 truncate" title={a.summary}>
          {a.summary}
        </span>
        {a.isError && <AlertTriangle className="h-3.5 w-3.5 shrink-0 text-red-500" />}
        {hasDetail && <ChevronDown className="h-3 w-3 shrink-0 transition-transform group-open/tool:rotate-180" />}
        <span className="shrink-0 tabular-nums text-slate-400 dark:text-slate-500">{fmtTime(a.ts)}</span>
      </summary>
      {hasDetail && (
        <div className="markdown-body mt-1 border-l-2 border-slate-200 pl-3 dark:border-slate-700" data-kind={a.kind}>
          {renderMarkdown(a.detail!)}
        </div>
      )}
    </details>
  );
}

/** 思考块:默认折叠的 <details>。 */
function ThinkingBlock({ a }: { a: Activity }) {
  const body = a.detail || a.summary;
  return (
    <details className="group/think ml-6 text-xs">
      <summary className="flex cursor-pointer list-none items-center gap-2 italic text-slate-400 dark:text-slate-500">
        <Brain className="h-3.5 w-3.5 shrink-0" />
        <span className="min-w-0 flex-1 truncate">思考过程{a.summary && a.detail ? `：${a.summary}` : ''}</span>
        <ChevronDown className="h-3 w-3 shrink-0 transition-transform group-open/think:rotate-180" />
        <span className="shrink-0 tabular-nums">{fmtTime(a.ts)}</span>
      </summary>
      <div className="markdown-body mt-1 border-l-2 border-slate-200 pl-3 dark:border-slate-700" data-kind="thinking">
        {renderMarkdown(body)}
      </div>
    </details>
  );
}

/** token 统计行(kind=usage / result 附带的用量)。 */
export function UsageLine({ a }: { a: Activity }) {
  const total = (a.inputTokens ?? 0) + (a.outputTokens ?? 0) + (a.cacheReadTokens ?? 0) + (a.cacheWriteTokens ?? 0);
  if (total === 0) return null;
  return (
    <div className="ml-6 flex items-center gap-1.5 text-[11px] text-slate-400 dark:text-slate-500">
      <Gauge className="h-3 w-3 shrink-0" />
      <span className="tabular-nums">
        输入 {a.inputTokens ?? 0} · 输出 {a.outputTokens ?? 0} · 缓存读 {a.cacheReadTokens ?? 0} · 缓存写{' '}
        {a.cacheWriteTokens ?? 0}
      </span>
    </div>
  );
}

export default function ActivityItem({ a }: { a: Activity }) {
  if (a.kind === 'user') {
    return <UserBubble summary={a.summary} />;
  }
  if (a.kind === 'intent') {
    return <UserBubble summary={a.summary} synthetic />;
  }
  if (a.kind === 'intercept_request') {
    return <ApprovalCard activity={a} />;
  }
  if (a.kind === 'tool_use' || a.kind === 'tool_result') {
    return <ToolRow a={a} />;
  }
  if (a.kind === 'thinking') {
    return <ThinkingBlock a={a} />;
  }
  if (a.kind === 'usage') {
    return <UsageLine a={a} />;
  }
  if (a.kind === 'round') {
    return (
      <div className="ml-6 flex items-center gap-2 text-[11px] text-slate-400 dark:text-slate-500">
        <span className="h-px flex-1 bg-slate-200 dark:bg-slate-700" />
        <span>{a.summary}</span>
        <span className="h-px flex-1 bg-slate-200 dark:bg-slate-700" />
      </div>
    );
  }
  // 流式渲染的部分文本(text_partial):任务活动流没有运行态上下文,一律由回合
  // result 行承载全文,不渲染 partial(对话页 MessageList 有 running 判定,那边渐进渲染)
  if (a.kind === 'text_partial') {
    return null;
  }
  // text / result / llm_switch / llm_failover / 其它带正文的类型
  const isError = a.isError === true;
  return (
    <div className="ml-6">
      <div className="flex items-center gap-1.5 text-[11px] text-slate-400 dark:text-slate-500">
        <Bot className={`h-3.5 w-3.5 shrink-0 ${a.kind === 'result' ? 'text-emerald-500' : ''}`} />
        <span>{workerLabel(a.worker)}</span>
        {a.kind === 'result' && (
          <span className="rounded-full bg-emerald-500/10 px-1.5 text-emerald-600 dark:text-emerald-400">结论</span>
        )}
        {(a.kind === 'llm_switch' || a.kind === 'llm_failover') && (
          <span className="rounded-full bg-amber-500/10 px-1.5 text-amber-600 dark:text-amber-400">
            {a.kind === 'llm_switch' ? '模型切换' : '故障转移'}
          </span>
        )}
        <span className="tabular-nums">{fmtTime(a.ts)}</span>
      </div>
      <div
        className={`markdown-body mt-1 min-w-0 text-sm ${isError ? 'text-red-500' : ''} ${
          a.kind === 'result' ? 'rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-2 dark:border-emerald-500/30 dark:bg-emerald-500/10' : ''
        }`}
        data-kind={a.kind}
      >
        {renderMarkdown(a.detail || a.summary)}
      </div>
      {a.kind === 'result' && <UsageLine a={a} />}
    </div>
  );
}
