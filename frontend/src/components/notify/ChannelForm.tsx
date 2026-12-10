// components/notify/ChannelForm.tsx — 渠道编辑抽屉的表单体(动态字段 + 推送策略 + 过滤规则)。
// 只负责编排:字段集来自 stores/notify/notifyFields 的 CHANNEL_FIELDS(kind 驱动),
// 密码框由 meta.kinds[].secret_keys 驱动(ConfigField 的 isSecret),数据流全部走
// useNotifyStore 的草稿(openDraft/setDraft/setDraftKind/setDraftConfig/saveDraft/testChannel)。
import { Send } from 'lucide-react';
import Select from '@/components/common/Select';
import Switch from '@/components/common/Switch';
import ConfigField from '@/components/notify/ChannelFields';
import { CHANNEL_FIELDS, KIND_LABEL, SEVERITY_OPTIONS, type ChannelForm } from '@/stores/notify/notifyFields';
import type { NotifyKind } from '@/stores/useNotifyStore';

interface ChannelFormProps {
  draft: ChannelForm;
  /** 全部渠道类型(meta.kinds;新建时也用它决定下拉) */
  kinds: NotifyKind[];
  /** 当前类型的凭据键(meta 驱动) */
  secretKeys: string[];
  /** 当前类型的官方建议限流(placeholder 用) */
  defaultRate: number;
  saving: boolean;
  testing: boolean;
  /** 编辑态类型锁定(改类型 = 凭据整套替换) */
  editing: boolean;
  onPatch: (patch: Partial<ChannelForm>) => void;
  onConfig: (key: string, value: unknown) => void;
  onKind: (kind: string) => void;
  onSave: () => void;
  onTest: () => void;
}

export default function ChannelForm({
  draft,
  kinds,
  secretKeys,
  defaultRate,
  saving,
  testing,
  editing,
  onPatch,
  onConfig,
  onKind,
  onSave,
  onTest,
}: ChannelFormProps) {
  const fields = CHANNEL_FIELDS[draft.kind] ?? [];
  const secret = new Set(secretKeys);

  return (
    <div className="flex flex-col gap-4">
      {/* 渠道类型(编辑态锁定:改类型 = 凭据字段整套替换) */}
      <div className="grid gap-1.5">
        <label className="text-xs text-slate-500 dark:text-slate-400">渠道类型</label>
        {editing ? (
          <div className="flex items-center justify-between rounded-md border border-slate-200 px-2.5 py-1.5 text-sm text-slate-600 dark:border-slate-800 dark:text-slate-300">
            <span>{KIND_LABEL[draft.kind] ?? draft.kind}</span>
            <code className="font-mono text-xs text-slate-400 dark:text-slate-500">{draft.kind}</code>
          </div>
        ) : (
          <Select
            value={draft.kind}
            onChange={onKind}
            options={kinds.map((k) => ({ value: k.kind, label: KIND_LABEL[k.kind] ?? k.kind }))}
          />
        )}
      </div>

      {/* 名称 */}
      <div className="grid gap-1.5">
        <label className="text-xs text-slate-500 dark:text-slate-400">
          渠道名称<span className="text-red-500">*</span>
        </label>
        <input
          className="input"
          placeholder="安全群 / oncall 群"
          value={draft.name}
          onChange={(e) => onPatch({ name: e.target.value })}
        />
      </div>

      {/* 动态字段(meta secret_keys 驱动密码框) */}
      {fields.length === 0 ? (
        <p className="text-sm text-slate-400 dark:text-slate-500">该渠道类型暂无字段定义。</p>
      ) : (
        fields.map((d) => (
          <ConfigField key={d.key} def={d} value={draft.config[d.key]} isSecret={secret.has(d.key)} onChange={(v) => onConfig(d.key, v)} />
        ))
      )}

      {/* 推送策略 */}
      <div className="grid grid-cols-2 gap-3">
        <div className="grid gap-1.5">
          <label className="text-xs text-slate-500 dark:text-slate-400">推送模式</label>
          <Select
            value={draft.mode}
            onChange={(v) => onPatch({ mode: v as ChannelForm['mode'] })}
            options={[
              { value: 'realtime', label: '实时' },
              { value: 'digest', label: '汇总' },
            ]}
          />
          <p className="text-xs text-slate-400 dark:text-slate-500">汇总按下方周期合并成一条推送。</p>
        </div>
        <div className="grid gap-1.5">
          <label className="text-xs text-slate-500 dark:text-slate-400">限流(条/分钟)</label>
          <input
            className="input"
            type="number"
            min={0}
            placeholder={defaultRate > 0 ? String(defaultRate) : '不限'}
            value={draft.ratePerMin}
            onChange={(e) => onPatch({ ratePerMin: e.target.value })}
          />
          <p className="text-xs text-slate-400 dark:text-slate-500">
            {defaultRate > 0 ? `官方建议 ${defaultRate} 条/分钟;留空即用建议值。` : '该渠道无已知限制;留空即不限流。'}
          </p>
        </div>
      </div>

      {/* 过滤规则 */}
      <div className="border-t border-slate-200 pt-3 dark:border-slate-800">
        <p className="mb-3 text-sm font-medium text-slate-700 dark:text-slate-200">过滤规则</p>
        <div className="grid gap-3">
          <div className="grid gap-1.5">
            <label className="text-xs text-slate-500 dark:text-slate-400">最低级别</label>
            <Select value={draft.minSeverity} onChange={(v) => onPatch({ minSeverity: v })} options={SEVERITY_OPTIONS} />
          </div>
          <div className="grid gap-1.5">
            <label className="text-xs text-slate-500 dark:text-slate-400">包含漏洞类型(行/逗号分隔,留空全收)</label>
            <textarea
              className="input resize-none text-xs"
              rows={2}
              placeholder={'SQL 注入\nRCE'}
              value={draft.includeText}
              onChange={(e) => onPatch({ includeText: e.target.value })}
            />
          </div>
          <div className="grid gap-1.5">
            <label className="text-xs text-slate-500 dark:text-slate-400">排除漏洞类型(优先于包含)</label>
            <textarea
              className="input resize-none text-xs"
              rows={2}
              placeholder={'信息收集'}
              value={draft.excludeText}
              onChange={(e) => onPatch({ excludeText: e.target.value })}
            />
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div className="grid gap-1.5">
              <label className="text-xs text-slate-500 dark:text-slate-400">限定任务 ID</label>
              <input
                className="input"
                placeholder="1, 2, 3"
                value={draft.taskIDsText}
                onChange={(e) => onPatch({ taskIDsText: e.target.value })}
              />
            </div>
            <div className="grid gap-1.5">
              <label className="text-xs text-slate-500 dark:text-slate-400">限定资产 ID</label>
              <input
                className="input"
                placeholder="10, 11"
                value={draft.assetIDsText}
                onChange={(e) => onPatch({ assetIDsText: e.target.value })}
              />
            </div>
          </div>
          <div className="flex items-center gap-2 text-sm text-slate-600 dark:text-slate-300">
            <Switch checked={draft.onStatusChange} onChange={(v) => onPatch({ onStatusChange: v })} />
            同时接收漏洞状态变更事件
          </div>
        </div>
      </div>

      {/* 启用 + 操作 */}
      <div className="flex items-center gap-2 text-sm text-slate-600 dark:text-slate-300">
        <Switch checked={draft.enabled} onChange={(v) => onPatch({ enabled: v })} />
        启用该渠道
      </div>

      <div className="flex gap-2 border-t border-slate-200 pt-3 dark:border-slate-800">
        <button
          type="button"
          onClick={onSave}
          disabled={saving}
          className="rounded-md bg-emerald-600 px-3 py-1.5 text-sm text-white hover:bg-emerald-500 disabled:opacity-50"
        >
          {saving ? '保存中…' : editing ? '保存' : '添加'}
        </button>
        {editing && (
          <button
            type="button"
            onClick={onTest}
            disabled={testing}
            title="用当前已保存的配置发一条测试消息"
            className="flex items-center gap-1.5 rounded-md border border-slate-300 px-3 py-1.5 text-sm text-slate-600 hover:bg-slate-100 disabled:opacity-50 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800"
          >
            <Send className={`h-3.5 w-3.5 ${testing ? 'animate-pulse' : ''}`} />
            {testing ? '发送中…' : '发送测试'}
          </button>
        )}
      </div>
    </div>
  );
}
