import { useEffect, useMemo, useState } from 'react';
import { Pencil, Plus, Trash2, X } from 'lucide-react';
import ConfirmDialog from '@/components/common/ConfirmDialog';
import Select from '@/components/common/Select';
import Switch from '@/components/common/Switch';
import {
  draftFromTrigger,
  emptyTriggerDraft,
  useAgentsStore,
  validateTriggerDraft,
  type TriggerDraft,
} from '@/stores/useAgentsStore';
import { useToastStore } from '@/stores/useToastStore';
import type { AgentTrigger } from '@/lib/types';

// 触发器分区(仅自定义 agent;server/triggers.go:Triggers only attach to CUSTOM agents)。
// 对照上游 agent-editor.tsx AgentTriggersTab(6997a46):
// - 触发后处理策略(run_mode serial|parallel / merge_mode by_task|all|none / max_parallel),
//   变更即存(PUT /agents/{key}/config 只带触发字段,server 以存量值回填其余);
// - 条件多选:定时(interval_sec)/发现 finding/目标达成/任务超时/工具调用(须选工具)/任务创建,
//   每个条件可配独立触发消息;新建 POST /agents/{key}/triggers,编辑 PATCH /api/triggers/{id};
// - 行内启停(Switch)= PATCH 全量字段翻转 enabled;删除 DELETE /api/triggers/{id}。
// 桌面版差异:删除加二次确认;工具多选加检索过滤(桌面内置工具目录更长)。

function condLabel(t: AgentTrigger): string {
  const parts: string[] = [];
  if (t.intervalSec > 0) parts.push(`每 ${t.intervalSec} 秒`);
  if (t.onFinding) parts.push('发现 finding');
  if (t.onGoalMet) parts.push('目标达成');
  if (t.onTaskTimeout) parts.push('任务超时');
  if (t.onToolCall) parts.push(`工具调用(${t.toolNames.length})`);
  if (t.onTaskCreate) parts.push('任务创建');
  return parts.join(' · ') || '未配置条件';
}

const EMPTY_DRAFT = emptyTriggerDraft();

export default function TriggerList() {
  const push = useToastStore((s) => s.push);
  const {
    detail,
    triggers,
    triggersLoading,
    triggerSaving,
    triggerError,
    tools,
    createTrigger,
    updateTrigger,
    deleteTrigger,
    toggleTrigger,
    saveTriggerBehavior,
  } = useAgentsStore();

  // 触发后处理策略(初值来自 agent 详情;变更即存)
  const [runMode, setRunMode] = useState<'serial' | 'parallel'>(detail?.agent.triggerRunMode ?? 'serial');
  const [mergeMode, setMergeMode] = useState<'by_task' | 'all' | 'none'>(detail?.agent.triggerMergeMode ?? 'all');
  const [maxParallel, setMaxParallel] = useState(String(detail?.agent.triggerMaxParallel ?? 5));
  useEffect(() => {
    setRunMode(detail?.agent.triggerRunMode ?? 'serial');
    setMergeMode(detail?.agent.triggerMergeMode ?? 'all');
    setMaxParallel(String(detail?.agent.triggerMaxParallel ?? 5));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [detail?.agent.key, detail?.agent.triggerRunMode, detail?.agent.triggerMergeMode, detail?.agent.triggerMaxParallel]);

  // 新建/编辑表单(null=新增模式)
  const [draft, setDraft] = useState<TriggerDraft>(EMPTY_DRAFT);
  const [editingId, setEditingId] = useState<number | null>(null);
  const [toolFilter, setToolFilter] = useState('');
  const [confirmDeleteId, setConfirmDeleteId] = useState<number | null>(null);

  const filteredTools = useMemo(() => {
    const q = toolFilter.trim().toLowerCase();
    if (!q) return tools;
    return tools.filter((t) => `${t.key} ${t.description}`.toLowerCase().includes(q));
  }, [tools, toolFilter]);

  const patch = (p: Partial<TriggerDraft>) => setDraft((d) => ({ ...d, ...p }));

  const saveBehavior = (p: Parameters<typeof saveTriggerBehavior>[0]) => {
    void saveTriggerBehavior(p).then((ok) => {
      if (!ok) push(useAgentsStore.getState().triggerError || '触发策略保存失败', 'error');
    });
  };

  const resetForm = () => {
    setEditingId(null);
    setDraft(EMPTY_DRAFT);
    setToolFilter('');
  };

  const startEdit = (t: AgentTrigger) => {
    setEditingId(t.id);
    setDraft(draftFromTrigger(t));
  };

  const submit = () => {
    const invalid = validateTriggerDraft(draft);
    if (invalid) {
      push(invalid, 'error');
      return;
    }
    const done = (ok: boolean) => {
      if (!ok) {
        push(useAgentsStore.getState().triggerError || '触发器保存失败', 'error');
        return;
      }
      push(editingId != null ? '触发器已更新' : '触发器已创建', 'success');
      resetForm();
    };
    if (editingId != null) void updateTrigger(editingId, draft).then(done);
    else void createTrigger(draft).then(done);
  };

  const handleToggle = (t: AgentTrigger) => {
    void toggleTrigger(t).then((ok) => {
      if (!ok) push(useAgentsStore.getState().triggerError || '触发器状态更新失败', 'error');
    });
  };

  const handleDelete = () => {
    const id = confirmDeleteId;
    setConfirmDeleteId(null);
    if (id == null) return;
    void deleteTrigger(id).then((ok) => {
      if (!ok) {
        push(useAgentsStore.getState().triggerError || '触发器删除失败', 'error');
        return;
      }
      if (editingId === id) resetForm();
      push('触发器已删除', 'success');
    });
  };

  const confirmTarget = triggers.find((t) => t.id === confirmDeleteId);

  return (
    <div className="flex flex-col gap-4">
      <p className="text-xs leading-relaxed text-slate-500 dark:text-slate-400">
        触发器命中任意条件后,以该条件配置的用户消息自动发起一次该 agent 的会话运行;仅自定义 agent 支持。
      </p>

      {triggerError && <p className="text-sm text-red-500">{triggerError}</p>}

      {/* 触发后处理策略 */}
      <div className="flex flex-col gap-3 rounded-lg border border-slate-200 p-3 dark:border-slate-800">
        <p className="text-xs text-slate-500 dark:text-slate-400">触发后处理策略</p>
        <div className="flex flex-wrap items-end gap-4">
          <label className="flex flex-col gap-1 text-xs">
            <span className="text-slate-600 dark:text-slate-300">运行方式</span>
            <div className="w-40">
              <Select
                value={runMode}
                onChange={(v) => {
                  const rm = v === 'parallel' ? 'parallel' : 'serial';
                  setRunMode(rm);
                  saveBehavior({ triggerRunMode: rm });
                }}
                options={[
                  { value: 'serial', label: '串行排队' },
                  { value: 'parallel', label: '并发运行' },
                ]}
              />
            </div>
          </label>
          <label className="flex flex-col gap-1 text-xs">
            <span className="text-slate-600 dark:text-slate-300">串行合并策略</span>
            <div className="w-44">
              <Select
                value={mergeMode}
                onChange={(v) => {
                  const mm = v === 'by_task' ? 'by_task' : v === 'none' ? 'none' : 'all';
                  setMergeMode(mm);
                  saveBehavior({ triggerMergeMode: mm });
                }}
                options={[
                  { value: 'by_task', label: '同任务合并' },
                  { value: 'all', label: '全部合并' },
                  { value: 'none', label: '不合并' },
                ]}
              />
            </div>
          </label>
          {runMode === 'parallel' && (
            <label className="flex flex-col gap-1 text-xs">
              <span className="text-slate-600 dark:text-slate-300">并发上限(0=不限)</span>
              <input
                type="number"
                min={0}
                className="input w-28"
                value={maxParallel}
                onChange={(e) => setMaxParallel(e.target.value)}
                onBlur={() => {
                  const n = Math.max(0, Math.floor(Number(maxParallel) || 0));
                  setMaxParallel(String(n));
                  saveBehavior({ triggerMaxParallel: n });
                }}
              />
            </label>
          )}
        </div>
        <p className="text-xs text-slate-400 dark:text-slate-500">
          {runMode === 'parallel'
            ? '每次触发各自并发一个会话,受并发上限约束'
            : mergeMode === 'by_task'
              ? '串行排队;同一任务的待触发合并为一次运行'
              : mergeMode === 'all'
                ? '串行排队;全部待触发合并为一次运行'
                : '串行排队;每次触发独立运行,不合并'}
        </p>
      </div>

      {/* 新建 / 编辑触发器 */}
      <div className="flex flex-col gap-3 rounded-lg border border-slate-200 p-3 dark:border-slate-800">
        <p className="text-xs text-slate-500 dark:text-slate-400">
          {editingId != null ? `编辑触发器 #${editingId}` : '新建触发器'}
        </p>

        <div className="flex flex-col gap-2">
          <label className="flex items-center gap-2 text-sm">
            <input
              type="checkbox"
              checked={draft.intervalSec > 0}
              onChange={(e) => patch({ intervalSec: e.target.checked ? 60 : 0 })}
            />
            定时触发
          </label>
          {draft.intervalSec > 0 && (
            <div className="flex flex-col gap-1.5 pl-6">
              <div className="flex items-center gap-2 text-xs">
                <span className="text-slate-600 dark:text-slate-300">间隔</span>
                <input
                  type="number"
                  min={1}
                  className="input w-24"
                  value={draft.intervalSec}
                  onChange={(e) => patch({ intervalSec: Math.max(1, Math.floor(Number(e.target.value) || 1)) })}
                />
                <span className="text-slate-400 dark:text-slate-500">秒</span>
              </div>
              <textarea
                className="input text-xs"
                rows={2}
                placeholder="定时触发时发送的用户消息(留空=仅上下文)"
                value={draft.intervalMessage}
                onChange={(e) => patch({ intervalMessage: e.target.value })}
              />
            </div>
          )}
        </div>

        {(
          [
            ['onFinding', '发现 finding 时', 'findingMessage', '发现 finding 时发送的用户消息'],
            ['onGoalMet', '目标达成时', 'goalMessage', '目标达成时发送的用户消息'],
            ['onTaskTimeout', '任务超时时', 'taskTimeoutMessage', '任务超时时发送的用户消息'],
            ['onTaskCreate', '任务创建时', 'taskCreateMessage', '任务创建时发送的用户消息'],
          ] as const
        ).map(([field, label, msgField, msgPlaceholder]) => (
          <div key={field} className="flex flex-col gap-2">
            <label className="flex items-center gap-2 text-sm">
              <input type="checkbox" checked={draft[field]} onChange={(e) => patch({ [field]: e.target.checked })} />
              {label}
            </label>
            {draft[field] && (
              <textarea
                className="input text-xs"
                rows={2}
                placeholder={msgPlaceholder}
                value={draft[msgField]}
                onChange={(e) => patch({ [msgField]: e.target.value })}
              />
            )}
          </div>
        ))}

        <div className="flex flex-col gap-2">
          <label className="flex items-center gap-2 text-sm">
            <input type="checkbox" checked={draft.onToolCall} onChange={(e) => patch({ onToolCall: e.target.checked })} />
            工具调用时
          </label>
          {draft.onToolCall && (
            <div className="flex flex-col gap-1.5 pl-6">
              <p className="text-xs text-slate-500 dark:text-slate-400">
                选中 <b>{draft.toolNames.length}</b> 个工具(至少一个)
              </p>
              <input
                type="text"
                className="input"
                placeholder="过滤工具…"
                value={toolFilter}
                onChange={(e) => setToolFilter(e.target.value)}
              />
              <div className="max-h-40 overflow-y-auto rounded-md border border-slate-200 p-2 dark:border-slate-700">
                {filteredTools.length === 0 && (
                  <span className="text-xs text-slate-400 dark:text-slate-500">
                    {tools.length === 0 ? '工具目录为空' : '无匹配工具'}
                  </span>
                )}
                <div className="grid gap-1">
                  {filteredTools.map((tool) => (
                    <label key={tool.key} className="flex items-start gap-2 text-xs">
                      <input
                        type="checkbox"
                        className="mt-0.5"
                        checked={draft.toolNames.includes(tool.key)}
                        onChange={() =>
                          patch({
                            toolNames: draft.toolNames.includes(tool.key)
                              ? draft.toolNames.filter((k) => k !== tool.key)
                              : [...draft.toolNames, tool.key],
                          })
                        }
                      />
                      <span className="min-w-0">
                        <span className="font-medium">{tool.key}</span>
                        {tool.description && (
                          <span className="truncate text-slate-500 dark:text-slate-400"> {tool.description}</span>
                        )}
                      </span>
                    </label>
                  ))}
                </div>
              </div>
              <textarea
                className="input text-xs"
                rows={2}
                placeholder="工具调用触发时发送的用户消息"
                value={draft.toolCallMessage}
                onChange={(e) => patch({ toolCallMessage: e.target.value })}
              />
            </div>
          )}
        </div>

        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={submit}
            disabled={triggerSaving}
            className="flex items-center gap-1.5 rounded-md bg-emerald-600 px-3 py-1.5 text-sm text-white hover:bg-emerald-500 disabled:opacity-50"
          >
            <Plus className="h-4 w-4" /> {triggerSaving ? '保存中…' : editingId != null ? '保存修改' : '添加触发器'}
          </button>
          {editingId != null && (
            <button
              type="button"
              onClick={resetForm}
              disabled={triggerSaving}
              className="flex items-center gap-1.5 rounded-md border border-slate-300 px-3 py-1.5 text-sm text-slate-600 hover:bg-slate-100 disabled:opacity-50 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800"
            >
              <X className="h-4 w-4" /> 取消编辑
            </button>
          )}
        </div>
      </div>

      {/* 已有触发器 */}
      <div className="flex flex-col gap-2">
        <p className="text-xs text-slate-500 dark:text-slate-400">已有触发器({triggers.length})</p>
        {triggersLoading && <p className="text-sm text-slate-500 dark:text-slate-400">加载中…</p>}
        {!triggersLoading && triggers.length === 0 && (
          <p className="text-xs text-slate-400 dark:text-slate-500">暂无触发器,用上方表单添加。</p>
        )}
        {triggers.map((t) => (
          <div
            key={t.id}
            className={`flex items-start gap-2 rounded-md border p-2 text-sm ${
              editingId === t.id
                ? 'border-emerald-400 bg-emerald-500/5 dark:border-emerald-600'
                : 'border-slate-200 dark:border-slate-800'
            }`}
          >
            <div className="mt-1">
              <Switch checked={t.enabled} onChange={() => handleToggle(t)} />
            </div>
            <div className="min-w-0 flex-1">
              <div className="flex flex-wrap items-center gap-1.5">
                <span className="font-medium">{condLabel(t)}</span>
                {!t.enabled && (
                  <span className="rounded border border-slate-300 px-1 py-0 text-[10px] text-red-500 dark:border-slate-600">
                    已停用
                  </span>
                )}
                {t.lastFire && (
                  <span className="text-[10px] text-slate-400 dark:text-slate-500">
                    上次触发 {formatFire(t.lastFire)}
                  </span>
                )}
              </div>
              <div className="grid gap-0.5 text-xs text-slate-500 dark:text-slate-400">
                {t.intervalSec > 0 && t.intervalMessage && <div className="truncate">定时:{t.intervalMessage}</div>}
                {t.onFinding && t.findingMessage && <div className="truncate">finding:{t.findingMessage}</div>}
                {t.onGoalMet && t.goalMessage && <div className="truncate">目标达成:{t.goalMessage}</div>}
                {t.onTaskTimeout && t.taskTimeoutMessage && <div className="truncate">任务超时:{t.taskTimeoutMessage}</div>}
                {t.onTaskCreate && t.taskCreateMessage && <div className="truncate">任务创建:{t.taskCreateMessage}</div>}
                {t.onToolCall && (
                  <>
                    <div className="truncate">工具:{t.toolNames.join('、') || '(未选工具)'}</div>
                    {t.toolCallMessage && <div className="truncate">消息:{t.toolCallMessage}</div>}
                  </>
                )}
              </div>
            </div>
            <button
              type="button"
              title="编辑"
              onClick={() => startEdit(t)}
              className="shrink-0 rounded p-1.5 text-slate-500 hover:bg-slate-100 hover:text-slate-700 dark:text-slate-400 dark:hover:bg-slate-800 dark:hover:text-slate-200"
            >
              <Pencil className="h-3.5 w-3.5" />
            </button>
            <button
              type="button"
              title="删除"
              onClick={() => setConfirmDeleteId(t.id)}
              className="shrink-0 rounded p-1.5 text-slate-500 hover:bg-red-500/10 hover:text-red-600 dark:text-slate-400 dark:hover:text-red-400"
            >
              <Trash2 className="h-3.5 w-3.5" />
            </button>
          </div>
        ))}
      </div>

      <ConfirmDialog
        open={confirmDeleteId != null}
        title="删除触发器"
        message={`确认删除触发器 #${confirmDeleteId ?? ''}(${confirmTarget ? condLabel(confirmTarget) : ''})?删除后不可恢复。`}
        danger
        onConfirm={handleDelete}
        onCancel={() => setConfirmDeleteId(null)}
      />
    </div>
  );
}

function formatFire(ts: string): string {
  const d = new Date(ts);
  if (Number.isNaN(d.getTime())) return ts;
  const p = (n: number) => String(n).padStart(2, '0');
  return `${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}
