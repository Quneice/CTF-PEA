import { useEffect } from 'react';
import { Bug, ListTree, Target } from 'lucide-react';
import LlmChainCard from '@/components/task/LlmChainCard';
import type { TaskTabProps } from '@/components/task/tabRegistry';
import { useTaskDetailStore } from '@/stores/useTaskDetailStore';
import { useTaskOverviewStore } from '@/stores/useTaskOverviewStore';
import ConstraintsCard from './ConstraintsCard';
import GoalsCard from './GoalsCard';
import IntentTable from './IntentTable';
import ScopeCard from './ScopeCard';
import TokenByModelTable from './TokenByModelTable';

// 总览 tab(Phase 2 Task 6 增强):保留 Phase 1 指标卡/严重度分级/任务信息卡(外壳测试锚定),
// 其下挂六张管理卡(语义对照 up:web/src/app/(main)/function/tasks/detail/_tabs/overview-tab.tsx):
// 目标管理 / 操作约束 / 测试范围 / LLM 配置链(Ruling-14)/ Token 按模型(+LLM 解析)/ 意图表(重跑)。
// 数据面在 useTaskOverviewStore(链编辑域独立在 useTaskLlmChainStore,store 565 行逼近 600 上限);
// 详情摘要(名称/状态/指标)沿用 useTaskDetailStore(外壳已 open)。

const POLL_MS = 5000;

export default function OverviewTab({ taskId }: TaskTabProps) {
  const overview = useTaskDetailStore((s) => s.overview);
  const setShareGlobalAssets = useTaskDetailStore((s) => s.setShareGlobalAssets);
  const open = useTaskOverviewStore((s) => s.open);

  useEffect(() => {
    void open(taskId);
    const timer = setInterval(() => void useTaskOverviewStore.getState().refresh(), POLL_MS);
    return () => {
      clearInterval(timer);
      useTaskOverviewStore.getState().close();
    };
  }, [taskId, open]);

  if (!overview) return null;
  const f = overview.findings;
  return (
    <div className="space-y-4">
      <div className="grid grid-cols-2 gap-4 xl:grid-cols-4">
        <Card icon={Target} label="目标达成" value={`${overview.goalsMet}/${overview.goalsTotal}`} />
        <Card icon={Bug} label="漏洞总数" value={overview.findingsTotal} />
        <Card icon={ListTree} label="运行中 Worker" value={overview.inFlight} />
        <Card icon={ListTree} label="Token 用量" value={`${overview.tokens.input + overview.tokens.output}`} />
      </div>
      <div className="grid grid-cols-2 gap-4 xl:grid-cols-4">
        <SeverityCard label="严重" n={f.critical} cls="text-red-500" />
        <SeverityCard label="高危" n={f.high} cls="text-orange-500" />
        <SeverityCard label="中危" n={f.medium} cls="text-amber-500" />
        <SeverityCard label="低危" n={f.low} cls="text-sky-500" />
      </div>
      <div className="space-y-2 rounded-xl border border-slate-200 bg-white p-4 text-sm dark:border-slate-800 dark:bg-slate-900">
        <div>
          <span className="text-slate-500 dark:text-slate-400">任务目标:</span>
          {overview.goal || '—'}
        </div>
        <div>
          <span className="text-slate-500 dark:text-slate-400">描述:</span>
          <span className="whitespace-pre-wrap">{overview.description || '—'}</span>
        </div>
        {overview.remark && (
          <div>
            <span className="text-slate-500 dark:text-slate-400">备注:</span>
            <span className="whitespace-pre-wrap">{overview.remark}</span>
          </div>
        )}
        <div>
          <span className="text-slate-500 dark:text-slate-400">创建时间:</span>
          {overview.createdAt ? overview.createdAt.replace('T', ' ').slice(0, 19) : '—'}
        </div>
        <label className="flex items-center gap-2 pt-1 text-xs">
          <input
            type="checkbox"
            aria-label="共享全局资产"
            className="h-4 w-4 accent-emerald-600"
            checked={!!overview.shareGlobalAssets}
            onChange={(e) => void setShareGlobalAssets(e.target.checked)}
          />
          <span className="text-slate-500 dark:text-slate-400">共享全局资产:</span>
          <span className="text-slate-600 dark:text-slate-300">本任务 AI 可检索整个资产库（含公司名）</span>
        </label>
      </div>
      <GoalsCard taskId={taskId} />
      <ConstraintsCard taskId={taskId} />
      <ScopeCard taskId={taskId} />
      <LlmChainCard taskId={taskId} />
      <TokenByModelTable />
      <IntentTable taskId={taskId} />
    </div>
  );
}

function Card({ icon: Icon, label, value }: { icon: typeof Target; label: string; value: number | string }) {
  return (
    <div className="flex items-center gap-3 rounded-xl border border-slate-200 bg-white p-4 dark:border-slate-800 dark:bg-slate-900">
      <div className="rounded-lg bg-emerald-500/10 p-2 text-emerald-600 dark:text-emerald-400">
        <Icon className="h-5 w-5" />
      </div>
      <div className="min-w-0">
        <p className="text-xs text-slate-500 dark:text-slate-400">{label}</p>
        <p className="truncate text-xl font-semibold">{value}</p>
      </div>
    </div>
  );
}

function SeverityCard({ label, n, cls }: { label: string; n: number; cls: string }) {
  return (
    <div className="rounded-xl border border-slate-200 bg-white p-4 dark:border-slate-800 dark:bg-slate-900">
      <p className="text-xs text-slate-500 dark:text-slate-400">{label}漏洞</p>
      <p className={`text-xl font-semibold ${n > 0 ? cls : 'text-slate-400'}`}>{n}</p>
    </div>
  );
}
