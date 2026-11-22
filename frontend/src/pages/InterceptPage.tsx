import { useEffect, useState } from 'react';
import { ListFilter, Pencil, Plus, ShieldAlert, Trash2 } from 'lucide-react';
import ConfirmDialog from '@/components/common/ConfirmDialog';
import EmptyState from '@/components/common/EmptyState';
import Switch from '@/components/common/Switch';
import Tabs from '@/components/common/Tabs';
import JudgeCard from '@/components/intercept/JudgeCard';
import { ACTION_LABELS } from '@/components/intercept/labels';
import RuleEditorDrawer from '@/components/intercept/RuleEditorDrawer';
import ToolScopeDrawer from '@/components/intercept/ToolScopeDrawer';
import {
  MATCH_TARGET_LABELS,
  MATCH_TYPE_LABELS,
  type InterceptRule,
} from '@/stores/intercept/interceptDomain';
import { useInterceptConfigStore } from '@/stores/useInterceptConfigStore';
import { useToastStore } from '@/stores/useToastStore';

/** 规则动作徽章(拒绝 red / 转人工 amber / 放行 emerald)。 */
function ActionBadge({ action }: { action: string }) {
  const cls =
    action === 'deny'
      ? 'bg-red-500/10 text-red-600 dark:text-red-400'
      : action === 'ask'
        ? 'bg-amber-500/10 text-amber-600 dark:text-amber-400'
        : 'bg-emerald-500/10 text-emerald-600 dark:text-emerald-400';
  return <span className={`rounded-full px-2 py-0.5 text-xs ${cls}`}>{ACTION_LABELS[action] ?? action}</span>;
}

/**
 * 拦截规则配置页(对照上游 system/intercept/page.tsx,1150 行,语义对照不抄代码):
 * - 工具范围信息条(0 个工具时 amber 警示;规则匹配与模型兜底共用此范围)
 * - 页签「拦截规则」:规则表(优先级/名称/匹配目标/匹配方式/匹配内容/动作/启用)+ 新建编辑抽屉 + 删除确认
 * - 页签「模型兜底」:JudgeCard(LLM 兜底审批配置 + 用量统计)
 */
export default function InterceptPage() {
  const push = useToastStore((s) => s.push);
  const rules = useInterceptConfigStore((s) => s.rules);
  const rulesLoading = useInterceptConfigStore((s) => s.rulesLoading);
  const rulesError = useInterceptConfigStore((s) => s.rulesError);
  const scopeTools = useInterceptConfigStore((s) => s.scopeTools);
  const loadRules = useInterceptConfigStore((s) => s.loadRules);
  const loadScope = useInterceptConfigStore((s) => s.loadScope);
  const deleteRule = useInterceptConfigStore((s) => s.deleteRule);
  const toggleRule = useInterceptConfigStore((s) => s.toggleRule);

  const [tab, setTab] = useState('rules');
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [editing, setEditing] = useState<InterceptRule | null>(null);
  const [scopeOpen, setScopeOpen] = useState(false);
  const [pendingDelete, setPendingDelete] = useState<InterceptRule | null>(null);

  useEffect(() => {
    void loadRules();
    void loadScope();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const openNew = () => {
    setEditing(null);
    setDrawerOpen(true);
  };
  const openEdit = (rule: InterceptRule) => {
    setEditing(rule);
    setDrawerOpen(true);
  };

  const handleToggle = (rule: InterceptRule) => {
    void toggleRule(rule).then((ok) => {
      if (!ok) push(useInterceptConfigStore.getState().rulesError || '规则开关更新失败', 'error');
    });
  };

  const handleDelete = () => {
    const rule = pendingDelete;
    setPendingDelete(null);
    if (!rule) return;
    void deleteRule(rule.id).then((ok) => {
      if (ok) push(`已删除规则:${rule.name}`, 'success');
      else push(useInterceptConfigStore.getState().rulesError || '规则删除失败', 'error');
    });
  };

  return (
    <div className="mx-auto flex w-full max-w-7xl flex-col gap-4 p-4 sm:p-6">
      {/* 头部 */}
      <div className="flex items-center gap-2.5">
        <ShieldAlert className="h-5 w-5 shrink-0 text-slate-400 dark:text-slate-500" />
        <div>
          <h1 className="text-base font-semibold text-slate-800 dark:text-slate-100">拦截规则</h1>
          <p className="text-xs text-slate-400 dark:text-slate-500">工具调用的规则拦截与 LLM 兜底审批;命中规则的动作优先于模型判定</p>
        </div>
      </div>

      {/* 工具范围信息条 */}
      <div
        className={`flex flex-wrap items-center justify-between gap-3 rounded-lg border px-4 py-2.5 ${
          scopeTools.length === 0 ? 'border-amber-500/60 bg-amber-500/5' : 'border-slate-200 bg-slate-50 dark:border-slate-800 dark:bg-slate-900'
        }`}
      >
        <div className="flex min-w-0 items-center gap-2 text-sm">
          <ListFilter className="h-4 w-4 shrink-0 text-slate-400 dark:text-slate-500" />
          <span className="shrink-0 font-medium text-slate-700 dark:text-slate-200">工具范围</span>
          {scopeTools.length === 0 ? (
            <span className="text-amber-700 dark:text-amber-500">尚未配置任何工具 —— 规则与模型兜底都不会介入,请先设置范围</span>
          ) : (
            <>
              <span className="shrink-0 rounded-full bg-slate-200/70 px-2 py-0.5 text-xs text-slate-600 dark:bg-slate-800 dark:text-slate-300">
                {scopeTools.length} 个工具
              </span>
              <span className="truncate text-slate-500 dark:text-slate-400" title={scopeTools.join('、')}>
                {scopeTools.join('、')}
              </span>
            </>
          )}
        </div>
        <button
          type="button"
          onClick={() => setScopeOpen(true)}
          className={`inline-flex shrink-0 items-center gap-1 rounded-md px-3 py-1.5 text-sm ${
            scopeTools.length === 0
              ? 'bg-emerald-600 text-white hover:bg-emerald-500'
              : 'border border-slate-300 text-slate-600 hover:bg-slate-100 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800'
          }`}
        >
          <ListFilter className="h-4 w-4" />
          设置范围
        </button>
      </div>

      {rulesError && (
        <p className="text-sm text-red-500">
          {rulesError}
          <button type="button" onClick={() => void loadRules()} className="ml-2 underline">
            重试
          </button>
        </p>
      )}

      {/* 页签 */}
      <Tabs
        tabs={[
          { key: 'rules', label: `拦截规则(${rules.length})` },
          { key: 'judge', label: '模型兜底' },
        ]}
        active={tab}
        onChange={setTab}
      />

      {tab === 'rules' && (
        <div className="flex flex-col gap-3">
          <div className="flex items-center justify-between gap-3">
            <p className="text-xs text-slate-400 dark:text-slate-500">按优先级从高到低匹配;首条命中生效,未命中的调用交模型兜底(若已开启)</p>
            <button
              type="button"
              onClick={openNew}
              className="inline-flex shrink-0 items-center gap-1 rounded-md bg-emerald-600 px-3 py-1.5 text-sm text-white hover:bg-emerald-500"
            >
              <Plus className="h-4 w-4" />
              新建规则
            </button>
          </div>

          <div className="overflow-x-auto rounded-xl border border-slate-200 bg-white dark:border-slate-800 dark:bg-slate-900">
            {rulesLoading && rules.length === 0 ? (
              <div className="py-12 text-center text-sm text-slate-500">加载中…</div>
            ) : rules.length === 0 ? (
              <div className="p-6">
                <EmptyState
                  icon={ShieldAlert}
                  title="暂无拦截规则"
                  hint="新建规则按工具名/入参匹配,命中后放行、转人工或拒绝。"
                  action={
                    <button
                      type="button"
                      onClick={openNew}
                      className="inline-flex items-center gap-1 rounded-md border border-slate-300 px-3 py-1.5 text-sm text-slate-600 hover:bg-slate-100 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800"
                    >
                      <Plus className="h-4 w-4" />
                      新建规则
                    </button>
                  }
                />
              </div>
            ) : (
              <table className="w-full text-sm">
                <thead>
                  <tr className="border-b border-slate-200 text-left text-xs text-slate-500 dark:border-slate-800 dark:text-slate-400">
                    <th className="w-16 px-4 py-2.5 font-medium">优先级</th>
                    <th className="px-4 py-2.5 font-medium">名称</th>
                    <th className="hidden px-4 py-2.5 font-medium md:table-cell">匹配目标</th>
                    <th className="hidden px-4 py-2.5 font-medium md:table-cell">方式</th>
                    <th className="px-4 py-2.5 font-medium">匹配内容</th>
                    <th className="px-4 py-2.5 font-medium">动作</th>
                    <th className="w-16 px-4 py-2.5 text-center font-medium">启用</th>
                    <th className="w-20 px-4 py-2.5 text-right font-medium">操作</th>
                  </tr>
                </thead>
                <tbody>
                  {rules.map((rule) => (
                    <tr
                      key={rule.id}
                      className={`border-b border-slate-100 last:border-0 dark:border-slate-800/60 ${rule.enabled ? '' : 'opacity-40'}`}
                    >
                      <td className="px-4 py-2.5 font-mono text-xs tabular-nums text-slate-500 dark:text-slate-400">{rule.priority}</td>
                      <td className="px-4 py-2.5 font-medium text-slate-800 dark:text-slate-100">{rule.name}</td>
                      <td className="hidden px-4 py-2.5 text-xs text-slate-500 md:table-cell dark:text-slate-400">
                        {MATCH_TARGET_LABELS[rule.matchTarget]}
                      </td>
                      <td className="hidden px-4 py-2.5 text-xs text-slate-500 md:table-cell dark:text-slate-400">
                        {MATCH_TYPE_LABELS[rule.matchType]}
                      </td>
                      <td className="max-w-[240px] px-4 py-2.5">
                        <code className="block truncate rounded bg-slate-100 px-1.5 py-0.5 font-mono text-xs dark:bg-slate-800">
                          {rule.pattern}
                        </code>
                      </td>
                      <td className="px-4 py-2.5">
                        <ActionBadge action={rule.action} />
                      </td>
                      <td className="px-4 py-2.5 text-center">
                        <Switch checked={rule.enabled} onChange={() => handleToggle(rule)} />
                      </td>
                      <td className="px-4 py-2.5">
                        <div className="flex items-center justify-end gap-1">
                          <button
                            type="button"
                            aria-label={`编辑 ${rule.name}`}
                            onClick={() => openEdit(rule)}
                            className="rounded-md border border-slate-200 p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-600 dark:border-slate-800 dark:hover:bg-slate-800"
                          >
                            <Pencil className="h-3.5 w-3.5" />
                          </button>
                          <button
                            type="button"
                            aria-label={`删除 ${rule.name}`}
                            onClick={() => setPendingDelete(rule)}
                            className="rounded-md border border-slate-200 p-1 text-slate-400 hover:bg-slate-100 hover:text-red-500 dark:border-slate-800 dark:hover:bg-slate-800"
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </button>
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </div>
        </div>
      )}

      {tab === 'judge' && <JudgeCard />}

      {/* 新建/编辑抽屉 */}
      <RuleEditorDrawer open={drawerOpen} editing={editing} onClose={() => setDrawerOpen(false)} />

      {/* 工具范围抽屉 */}
      <ToolScopeDrawer open={scopeOpen} onClose={() => setScopeOpen(false)} />

      {/* 删除确认 */}
      <ConfirmDialog
        open={pendingDelete !== null}
        danger
        title={`删除规则「${pendingDelete?.name ?? ''}」`}
        message="删除后该规则立即失效;正在等待审批的调用不受影响。"
        onConfirm={handleDelete}
        onCancel={() => setPendingDelete(null)}
      />
    </div>
  );
}
