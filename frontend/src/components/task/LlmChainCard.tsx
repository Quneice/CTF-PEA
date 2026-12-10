import { useEffect, useRef, useState } from 'react';
import { ArrowDown, ArrowUp, Link2, Plus, RotateCcw, Save, X } from 'lucide-react';
import Select from '@/components/common/Select';
import { useLlmSettingsStore } from '@/stores/useLlmSettingsStore';
import { moveChainEntry, removeChainEntry, useTaskLlmChainStore } from '@/stores/useTaskLlmChainStore';
import { useTaskOverviewStore } from '@/stores/useTaskOverviewStore';
import { SOURCE_LABEL } from './overview/TokenByModelTable';

// 任务详情 · LLM profile 链编辑卡(Ruling-14 补微任务)。
// 语义(上游参照 6997a46 TaskLLMProfileChain):链=有序 profile 列表,决定该任务的
// planner/worker 模型路由;第一档初始生效(server 不传 active 时落链首,db/task_context.go:420),
// 其余为 failover 备份;空链=跟随全局(agent-binding/global 兜底)。
// 数据面:useTaskLlmChainStore(loadChain 初值 / saveChain PUT body {llm_profile_ids},
// 契约留证见 store 文件头);profiles 复用 useLlmSettingsStore(勿重拉,仅在为空时装载一次);
// 每档 resolution 信息与保存后的解析刷新复用 T6 已有映射(useTaskOverviewStore.llmResolution
// + TokenByModelTable 导出的 SOURCE_LABEL)。server 侧 jev 格式 profile 仅评审用
// (validateTaskProfileIDs → ErrJevProfileJudgeOnly),不进候选;重复 id server 拒收,候选排除在链内者。

interface LlmChainCardProps {
  taskId: string;
}

/** 单档信息行:name + format/model(档内解析信息);缺失的 profile 给 #id 兜底。 */
function ChainRow({
  id,
  index,
  total,
  name,
  detail,
  onMove,
  onRemove,
  disabled,
}: {
  id: number;
  index: number;
  total: number;
  name: string;
  detail: string;
  onMove: (index: number, offset: -1 | 1) => void;
  onRemove: (id: number) => void;
  disabled: boolean;
}) {
  return (
    <li className="flex items-center gap-2 py-2">
      <span className="w-5 shrink-0 text-center font-mono text-xs text-slate-400 dark:text-slate-500">{index + 1}</span>
      <div className="min-w-0 flex-1">
        <p className="truncate text-sm font-medium">
          {name}
          {index === 0 && (
            <span className="ml-2 rounded bg-emerald-100 px-1.5 py-0.5 text-xs text-emerald-700 dark:bg-emerald-900/40 dark:text-emerald-300">
              初始生效
            </span>
          )}
          {index > 0 && (
            <span className="ml-2 rounded bg-slate-100 px-1.5 py-0.5 text-xs text-slate-500 dark:bg-slate-800 dark:text-slate-400">
              备份 {index}
            </span>
          )}
        </p>
        <p className="truncate font-mono text-xs text-slate-500 dark:text-slate-400">{detail}</p>
      </div>
      <div className="flex shrink-0 items-center gap-0.5">
        <button
          type="button"
          aria-label={`上移第${index + 1}档`}
          disabled={disabled || index === 0}
          onClick={() => onMove(index, -1)}
          className="rounded p-1 text-slate-500 hover:bg-slate-100 disabled:opacity-30 dark:text-slate-400 dark:hover:bg-slate-800"
        >
          <ArrowUp className="h-4 w-4" />
        </button>
        <button
          type="button"
          aria-label={`下移第${index + 1}档`}
          disabled={disabled || index === total - 1}
          onClick={() => onMove(index, 1)}
          className="rounded p-1 text-slate-500 hover:bg-slate-100 disabled:opacity-30 dark:text-slate-400 dark:hover:bg-slate-800"
        >
          <ArrowDown className="h-4 w-4" />
        </button>
        <button
          type="button"
          aria-label={`移除 ${name || `#${id}`}`}
          disabled={disabled}
          onClick={() => onRemove(id)}
          className="rounded p-1 text-red-500 dark:text-red-400 hover:bg-red-50 disabled:opacity-30 dark:hover:bg-red-950/40"
        >
          <X className="h-4 w-4" />
        </button>
      </div>
    </li>
  );
}

/** 主 Agent 当前解析行(复用 T6 的 llmResolution + SOURCE_LABEL 映射;保存成功后随 refresh 刷新)。 */
function MainResolutionLine() {
  const resolution = useTaskOverviewStore((s) => s.llmResolution['mainagent']);
  if (!resolution) return null;
  const detail = [resolution.format, resolution.model].filter(Boolean).join(' / ');
  return (
    <div className="flex flex-wrap items-center gap-2 border-t border-slate-100 pt-2 text-xs dark:border-slate-800">
      <span className="text-slate-400 dark:text-slate-500">当前解析(主 Agent):</span>
      <span className="font-medium">{resolution.name || '默认配置'}</span>
      {detail && <span className="font-mono text-slate-500 dark:text-slate-400">{detail}</span>}
      <span className="rounded bg-slate-100 px-1.5 py-0.5 text-slate-500 dark:bg-slate-800 dark:text-slate-400">
        {SOURCE_LABEL[resolution.source] ?? resolution.source}
      </span>
      {resolution.available ? (
        <span className="text-emerald-600 dark:text-emerald-400">可用</span>
      ) : (
        <span className="text-red-500" title={resolution.reason}>
          {resolution.reason || '不可用'}
        </span>
      )}
    </div>
  );
}

export default function LlmChainCard({ taskId }: LlmChainCardProps) {
  const { llmChain, loading, saving, error, loadChain, saveChain } = useTaskLlmChainStore();
  const profiles = useLlmSettingsStore((s) => s.profiles);
  const profilesLoading = useLlmSettingsStore((s) => s.loading);
  const profilesError = useLlmSettingsStore((s) => s.error);

  // 编辑草稿:初值/保存成功后的 server 确认值同步自 store.llmChain
  const [draft, setDraft] = useState<number[]>(llmChain);
  const [pendingId, setPendingId] = useState('');
  useEffect(() => setDraft(llmChain), [llmChain]);

  // 链初值随任务进入/切换装载
  useEffect(() => {
    void loadChain(taskId);
    return () => useTaskLlmChainStore.getState().close();
  }, [taskId, loadChain]);

  // profiles 复用 useLlmSettingsStore:为空时装载一次(勿重拉;失败不无限重试)
  const profilesTried = useRef(false);
  useEffect(() => {
    if (profilesTried.current || profiles.length > 0 || profilesLoading || profilesError) return;
    profilesTried.current = true;
    void useLlmSettingsStore.getState().load();
  }, [profiles.length, profilesLoading, profilesError]);

  const byId = new Map(profiles.map((p) => [Number(p.id), p]));
  // 候选:不在链内(防重复,server 拒收重复 id)且非 jev(仅评审用,server 400)
  const candidates = profiles.filter((p) => {
    const pid = Number(p.id);
    return Number.isFinite(pid) && pid > 0 && p.format !== 'jev' && !draft.includes(pid);
  });
  const dirty = draft.join(',') !== llmChain.join(',');

  const handleSave = async () => {
    const ok = await saveChain(draft);
    if (ok) await useTaskOverviewStore.getState().refresh(); // 成功刷新 resolution(T6 映射随之更新)
  };

  return (
    <div className="space-y-3 rounded-xl border border-slate-200 bg-white p-4 text-sm dark:border-slate-800 dark:bg-slate-900">
      <div className="flex flex-wrap items-center gap-2">
        <Link2 className="h-4 w-4 text-emerald-600 dark:text-emerald-400" />
        <span className="font-semibold">LLM 配置链</span>
        <span className="text-xs text-slate-400 dark:text-slate-500">
          有序配置决定本任务 planner/Worker 的模型路由;第一档初始生效,其余为故障转移备份
        </span>
        {dirty && !loading && (
          <span className="rounded bg-amber-100 px-1.5 py-0.5 text-xs text-amber-700 dark:bg-amber-900/40 dark:text-amber-300">
            未保存
          </span>
        )}
        <div className="ml-auto flex items-center gap-2">
          <button
            type="button"
            disabled={!dirty || saving || loading}
            onClick={() => setDraft(llmChain)}
            className="flex items-center gap-1 rounded-md border border-slate-300 px-2.5 py-1 text-xs text-slate-600 hover:bg-slate-100 disabled:opacity-40 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800"
          >
            <RotateCcw className="h-3.5 w-3.5" />
            重置
          </button>
          <button
            type="button"
            disabled={!dirty || saving || loading}
            onClick={() => void handleSave()}
            className="flex items-center gap-1 rounded-md bg-emerald-600 px-2.5 py-1 text-xs text-white hover:bg-emerald-500 disabled:opacity-40"
          >
            <Save className="h-3.5 w-3.5" />
            {saving ? '保存中…' : '保存链'}
          </button>
        </div>
      </div>

      {error && <p className="text-xs text-red-500 dark:text-red-400">{error}</p>}
      {loading ? (
        <p className="py-2 text-xs text-slate-400 dark:text-slate-500">加载中…</p>
      ) : draft.length === 0 ? (
        <p className="text-xs text-slate-400 dark:text-slate-500">
          空链:跟随全局(agent 绑定 → 全局激活配置 → 环境变量兜底)。
        </p>
      ) : (
        <ul className="divide-y divide-slate-100 rounded-lg border border-slate-200 dark:divide-slate-800 dark:border-slate-800">
          {draft.map((id, index) => {
            const p = byId.get(id);
            return (
              <ChainRow
                key={id}
                id={id}
                index={index}
                total={draft.length}
                name={p?.name || `#${id}`}
                detail={p ? [p.format, p.model].filter(Boolean).join(' / ') || '—' : '配置不存在或已删除'}
                onMove={(i, offset) => setDraft((cur) => moveChainEntry(cur, i, offset))}
                onRemove={(rid) => setDraft((cur) => removeChainEntry(cur, rid))}
                disabled={saving}
              />
            );
          })}
        </ul>
      )}

      {/* loading 时不显示追加行:此时 setDraft 会被 loadChain resolve 后的链同步覆盖,追加的 id 被静默丢弃 */}
      {candidates.length > 0 && !loading && (
        <div className="flex items-center gap-2">
          <Select
            value={pendingId}
            onChange={setPendingId}
            placeholder="从可选配置追加…"
            options={candidates.map((p) => ({
              value: p.id,
              label: `${p.name}${p.model ? `(${p.model})` : ''}`,
            }))}
          />
          <button
            type="button"
            disabled={!pendingId || saving}
            onClick={() => {
              const pid = Number(pendingId);
              if (!Number.isFinite(pid) || draft.includes(pid)) return;
              setDraft((cur) => [...cur, pid]);
              setPendingId('');
            }}
            className="flex shrink-0 items-center gap-1 rounded-md border border-slate-300 px-2.5 py-1.5 text-xs text-slate-600 hover:bg-slate-100 disabled:opacity-40 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800"
          >
            <Plus className="h-3.5 w-3.5" />
            追加
          </button>
        </div>
      )}

      <MainResolutionLine />
    </div>
  );
}
