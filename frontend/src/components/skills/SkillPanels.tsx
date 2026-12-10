import { AlertTriangle, Folder, FolderPlus, FilePlus } from 'lucide-react';
import EmptyState from '@/components/common/EmptyState';
import { formatDate } from '@/lib/formatters';
import { phaseLabel } from '@/lib/skillPhases';
import type { SkillMeta } from '@/lib/types';
import type { AgentOption, MissingSkillStat, SkillCall } from '@/stores/useSkillsStore';

// 技能页右栏两个面板(从 SkillsPage 拆出,先例 components/agents/AgentEditor):
// - SkillsOverview:未选中任何技能时的库总览(指标卡/调用排行/最近调用/未使用/缺口提示)
//   —— 纯 props 聚合(列表自带 per-skill 统计),不发额外请求
// - SkillDetail:选中技能的概览面板(元信息/关联 MCP/可见性/调用统计明细)
// - CheckboxRow:勾选行(新建抽屉与详情面板共用)

// ---- 复选行(新建抽屉与详情共用)----

export function CheckboxRow({
  label,
  hint,
  checked,
  onChange,
}: {
  label: string;
  hint?: string;
  checked: boolean;
  onChange: () => void;
}) {
  return (
    <label className="flex cursor-pointer items-center gap-2 text-sm">
      <input type="checkbox" checked={checked} onChange={onChange} className="h-4 w-4 accent-emerald-600" />
      <span className="truncate">{label}</span>
      {hint && <span className="font-mono text-xs text-slate-400 dark:text-slate-500">{hint}</span>}
    </label>
  );
}

// ---- 缺口清单弹层触发钮(agent 点名但库里没有的技能)----

export function missingTrigger(count: number) {
  return (
    <span className="flex items-center gap-1.5 rounded-md border border-amber-300 bg-amber-50 px-2.5 py-1.5 text-sm text-amber-700 dark:border-amber-900/60 dark:bg-amber-950/30 dark:text-amber-300">
      <AlertTriangle className="h-3.5 w-3.5" />
      {count} 个缺失技能
    </span>
  );
}

// ---- 库总览(纯 props 聚合,无额外请求)----

export function SkillsOverview({
  skills,
  missing,
  loading,
  onSelect,
}: {
  skills: SkillMeta[];
  missing: MissingSkillStat[];
  loading: boolean;
  onSelect: (name: string) => void;
}) {
  if (skills.length === 0) {
    return (
      <div className="flex h-full items-center justify-center">
        <EmptyState icon={Folder} title={loading ? '加载中…' : '技能库为空'} hint="左侧可新建技能,或上传 zip 安装。" />
      </div>
    );
  }

  const totalCalls = skills.reduce((n, s) => n + s.calls, 0);
  const used = skills.filter((s) => s.calls > 0).sort((a, b) => b.calls - a.calls);
  const neverUsed = skills.filter((s) => s.calls === 0);
  const recent = skills
    .filter((s) => s.lastUsed)
    .sort((a, b) => (a.lastUsed! < b.lastUsed! ? 1 : -1))
    .slice(0, 6);
  const missingCalls = missing.reduce((n, m) => n + m.calls, 0);
  const topCalls = used[0]?.calls ?? 0;

  const stats = [
    { label: '技能总数', value: String(skills.length), hint: `${used.length} 个被调用过` },
    { label: '总调用次数', value: String(totalCalls), hint: '' },
    {
      label: '从未调用',
      value: String(neverUsed.length),
      hint: neverUsed.length > 0 ? '考虑清理或补充说明' : '全部技能都被用过',
    },
    {
      label: '缺失调用',
      value: String(missingCalls),
      hint: missing.length > 0 ? `${missing.length} 个技能不存在` : '没有缺失',
    },
  ];

  return (
    <div className="mx-auto w-full max-w-3xl space-y-6 py-2">
      <div>
        <h2 className="text-sm font-semibold text-slate-800 dark:text-slate-100">技能库总览</h2>
        <p className="text-xs text-slate-400 dark:text-slate-500">agent 按需加载的流程手册;调用统计来自运行账本。</p>
      </div>

      <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        {stats.map((s) => (
          <div key={s.label} className="rounded-lg border border-slate-200 p-3 dark:border-slate-800">
            <p className="text-2xl font-semibold tabular-nums text-slate-800 dark:text-slate-100">{s.value}</p>
            <p className="text-xs font-medium text-slate-600 dark:text-slate-300">{s.label}</p>
            {s.hint && <p className="mt-0.5 text-[11px] text-slate-400 dark:text-slate-500">{s.hint}</p>}
          </div>
        ))}
      </div>

      <div className="space-y-2">
        <p className="text-xs text-slate-400 dark:text-slate-500">调用排行</p>
        {used.length === 0 ? (
          <p className="rounded-lg border border-dashed border-slate-300 p-4 text-center text-xs text-slate-400 dark:border-slate-700 dark:text-slate-500">
            还没有技能被调用过。
          </p>
        ) : (
          <div className="space-y-1.5">
            {used.slice(0, 8).map((s) => (
              <button
                key={s.name}
                type="button"
                onClick={() => onSelect(s.name)}
                className="group flex w-full items-center gap-3 rounded-md px-2 py-1.5 text-left hover:bg-slate-100 dark:hover:bg-slate-800"
              >
                <span className="w-40 shrink-0 truncate font-mono text-xs text-slate-600 dark:text-slate-300" title={s.name}>
                  {s.name}
                </span>
                <span className="relative h-2 min-w-0 flex-1 overflow-hidden rounded-full bg-slate-100 dark:bg-slate-800">
                  <span
                    className="absolute inset-y-0 left-0 rounded-full bg-emerald-500/70"
                    style={{ width: `${topCalls > 0 ? (s.calls / topCalls) * 100 : 0}%` }}
                  />
                </span>
                <span className="w-16 shrink-0 text-right text-xs tabular-nums text-slate-400 dark:text-slate-500">{s.calls} 次</span>
              </button>
            ))}
          </div>
        )}
      </div>

      <div className="grid gap-6 sm:grid-cols-2">
        <div className="space-y-2">
          <p className="text-xs text-slate-400 dark:text-slate-500">最近调用</p>
          {recent.length === 0 ? (
            <p className="text-xs text-slate-400 dark:text-slate-500">暂无记录。</p>
          ) : (
            <div className="space-y-1">
              {recent.map((s) => (
                <button
                  key={s.name}
                  type="button"
                  onClick={() => onSelect(s.name)}
                  className="flex w-full items-center gap-2 rounded px-1.5 py-1 text-left hover:bg-slate-100 dark:hover:bg-slate-800"
                >
                  <span className="min-w-0 flex-1 truncate font-mono text-xs text-slate-600 dark:text-slate-300" title={s.name}>
                    {s.name}
                  </span>
                  <span className="shrink-0 text-[11px] tabular-nums text-slate-400 dark:text-slate-500">{formatDate(s.lastUsed)}</span>
                </button>
              ))}
            </div>
          )}
        </div>
        <div className="space-y-2">
          <p className="text-xs text-slate-400 dark:text-slate-500">从未调用({neverUsed.length})</p>
          {neverUsed.length === 0 ? (
            <p className="text-xs text-slate-400 dark:text-slate-500">没有未使用技能。</p>
          ) : (
            <div className="flex flex-wrap gap-1.5">
              {neverUsed.map((s) => (
                <button
                  key={s.name}
                  type="button"
                  onClick={() => onSelect(s.name)}
                  title={s.name}
                  className="max-w-[12rem] truncate rounded border border-slate-300 px-2 py-0.5 font-mono text-xs text-slate-500 hover:bg-slate-100 dark:border-slate-700 dark:text-slate-400 dark:hover:bg-slate-800"
                >
                  {s.name}
                </button>
              ))}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

// ---- 技能详情(选中技能、未打开文件时的概览面板)----

interface SkillDetailProps {
  meta: SkillMeta;
  mcpNames: string[];
  agents: AgentOption[];
  visibility: string[];
  usageCalls: SkillCall[];
  usageLoading: boolean;
  onToggleMcp: (mcp: string, on: boolean) => void;
  onToggleVisibility: (agentId: string) => void;
}

export function SkillDetail({
  meta,
  mcpNames,
  agents,
  visibility,
  usageCalls,
  usageLoading,
  onToggleMcp,
  onToggleVisibility,
}: SkillDetailProps) {
  return (
    <div className="max-w-5xl space-y-5">
      <div>
        <h2 className="font-mono text-base font-semibold text-slate-800 dark:text-slate-100">{meta.name}</h2>
        {meta.description && <p className="mt-1 text-sm text-slate-500 dark:text-slate-400">{meta.description}</p>}
        <div className="mt-2 flex flex-wrap gap-2">
          {meta.license && (
            <span className="rounded border border-slate-300 px-1.5 py-0.5 text-xs text-slate-500 dark:border-slate-700 dark:text-slate-400">
              License: {meta.license}
            </span>
          )}
          {meta.compatibility && (
            <span className="rounded bg-slate-100 px-1.5 py-0.5 text-xs text-slate-500 dark:bg-slate-800 dark:text-slate-400">
              {meta.compatibility}
            </span>
          )}
          {(meta.phases ?? []).map((p) => (
            <span
              key={p}
              className="rounded border border-emerald-300 bg-emerald-50 px-1.5 py-0.5 text-xs text-emerald-700 dark:border-emerald-800 dark:bg-emerald-900/30 dark:text-emerald-300"
            >
              {phaseLabel(p)}
            </span>
          ))}
          <span className="rounded bg-slate-100 px-1.5 py-0.5 text-xs text-slate-500 dark:bg-slate-800 dark:text-slate-400">
            {meta.files.length} 个文件
          </span>
        </div>
      </div>

      <div className="flex flex-col gap-6 lg:flex-row-reverse lg:items-start">
        {/* 调用统计(窄屏时因 DOM 顺序在后,自然落到配置下方) */}
        <div className="space-y-2 lg:w-80 lg:shrink-0">
          <p className="text-xs text-slate-400 dark:text-slate-500">调用统计</p>
          <div className="grid grid-cols-3 gap-2">
            <div className="rounded-md border border-slate-200 p-2 dark:border-slate-800">
              <p className="text-lg font-semibold tabular-nums text-slate-800 dark:text-slate-100">{meta.calls}</p>
              <p className="text-xs text-slate-400 dark:text-slate-500">调用次数</p>
            </div>
            <div className="rounded-md border border-slate-200 p-2 dark:border-slate-800">
              <p className="text-lg font-semibold tabular-nums text-slate-800 dark:text-slate-100">{meta.tasks}</p>
              <p className="text-xs text-slate-400 dark:text-slate-500">任务数</p>
            </div>
            <div className="truncate rounded-md border border-slate-200 p-2 dark:border-slate-800">
              <p className="truncate text-sm font-medium text-slate-800 dark:text-slate-100" title={formatDate(meta.lastUsed)}>
                {formatDate(meta.lastUsed)}
              </p>
              <p className="text-xs text-slate-400 dark:text-slate-500">最近调用</p>
            </div>
          </div>
          {meta.usageAgents.length > 0 && (
            <div className="flex flex-wrap items-center gap-1">
              <span className="text-xs text-slate-400 dark:text-slate-500">使用 agent:</span>
              {meta.usageAgents.map((k) => (
                <span
                  key={k}
                  className="rounded bg-slate-100 px-1.5 py-0.5 text-xs text-slate-500 dark:bg-slate-800 dark:text-slate-400"
                >
                  {k}
                </span>
              ))}
            </div>
          )}
          {usageLoading ? (
            <p className="text-xs text-slate-400 dark:text-slate-500">加载调用明细…</p>
          ) : usageCalls.length > 0 ? (
            <div className="rounded-md border border-slate-200 dark:border-slate-800">
              <div className="border-b border-slate-200 px-2 py-1 text-xs text-slate-400 dark:border-slate-800 dark:text-slate-500">
                最近 {usageCalls.length} 条调用
              </div>
              <div className="max-h-56 overflow-y-auto">
                {usageCalls.map((c, i) => (
                  <div
                    key={`${c.ts}-${i}`}
                    className="flex items-center gap-2 border-b border-slate-100 px-2 py-1 text-xs last:border-b-0 dark:border-slate-800/60"
                  >
                    <span className="tabular-nums text-slate-400 dark:text-slate-500">{formatDate(c.ts)}</span>
                    <span className="rounded border border-slate-300 px-1 text-slate-500 dark:border-slate-700 dark:text-slate-400">
                      {c.agentKey || '—'}
                    </span>
                    <span className="ml-auto text-slate-400 dark:text-slate-500">
                      {c.taskId > 0 ? `任务 #${c.taskId}` : c.sessionId ? '对话' : '—'}
                    </span>
                  </div>
                ))}
              </div>
            </div>
          ) : (
            <p className="text-xs text-slate-400 dark:text-slate-500">暂无调用记录。</p>
          )}
        </div>

        {/* 关联 MCP + 可见性 + 文件清单 */}
        <div className="min-w-0 flex-1 space-y-5">
          <div className="space-y-2">
            <p className="text-xs text-slate-400 dark:text-slate-500">关联 MCP(加载时解锁)</p>
            {mcpNames.length === 0 ? (
              <p className="text-xs text-slate-400 dark:text-slate-500">暂无 MCP server。</p>
            ) : (
              <div className="flex flex-wrap gap-x-4 gap-y-2">
                {mcpNames.map((n) => {
                  const on = (meta.mcps ?? []).includes(n);
                  return <CheckboxRow key={n} label={n} checked={on} onChange={() => onToggleMcp(n, !on)} />;
                })}
              </div>
            )}
          </div>

          <div className="space-y-2">
            <p className="text-xs text-slate-400 dark:text-slate-500">对哪些 agent 可见</p>
            <div className="space-y-2">
              {agents.map((a) => (
                <CheckboxRow
                  key={a.id}
                  label={a.name}
                  hint={a.key}
                  checked={visibility.includes(a.id)}
                  onChange={() => onToggleVisibility(a.id)}
                />
              ))}
              {agents.length === 0 && <span className="text-xs text-slate-400 dark:text-slate-500">暂无 agent。</span>}
            </div>
          </div>

          <div className="space-y-2">
            <p className="text-xs text-slate-400 dark:text-slate-500">文件清单(左侧树中点开编辑)</p>
            <div className="flex flex-wrap gap-1.5">
              {meta.files.map((f) => (
                <span
                  key={f}
                  className="flex items-center gap-1 rounded bg-slate-100 px-1.5 py-0.5 font-mono text-xs text-slate-500 dark:bg-slate-800 dark:text-slate-400"
                  title={f}
                >
                  {f.endsWith('/') ? (
                    <FolderPlus className="h-3 w-3 shrink-0 text-amber-500" />
                  ) : (
                    <FilePlus className="h-3 w-3 shrink-0 text-slate-400 dark:text-slate-500" />
                  )}
                  {f}
                </span>
              ))}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
