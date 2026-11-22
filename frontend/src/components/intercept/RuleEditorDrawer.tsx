import { useEffect, useState } from 'react';
import Drawer from '@/components/common/Drawer';
import Select from '@/components/common/Select';
import Switch from '@/components/common/Switch';
import type { InterceptRule } from '@/stores/intercept/interceptDomain';
import {
  defaultRuleDraft,
  regexNeedsGoSyntax,
  ruleToDraft,
  validateRuleDraft,
  type MatchTarget,
  type MatchType,
  type RuleAction,
  type RuleDraft,
  type RuleTimeoutAction,
} from '@/stores/intercept/interceptDomain';
import { useInterceptConfigStore } from '@/stores/useInterceptConfigStore';
import { useToastStore } from '@/stores/useToastStore';

interface RuleEditorDrawerProps {
  open: boolean;
  /** null = 新建 */
  editing: InterceptRule | null;
  onClose: () => void;
}

/** 字段标签(input 上方的小字)。 */
function Field({ label, hint, children }: { label: string; hint?: string; children: React.ReactNode }) {
  return (
    <div className="grid gap-1.5">
      <label className="text-xs font-medium text-slate-500 dark:text-slate-400">{label}</label>
      {children}
      {hint && <p className="text-xs text-slate-400 dark:text-slate-500">{hint}</p>}
    </div>
  );
}

/**
 * 规则新建/编辑抽屉(对照上游 system/intercept/page.tsx 的 Sheet 表单,语义对照不抄代码):
 * 名称 + 优先级 / 匹配目标 + 匹配方式 + 匹配内容(regex 仅 JS 预览警示,Go RE2 由服务端终判)/
 * 动作(ask 附超时策略)/ 启用开关。保存走 store 的 saveRule(POST/PUT),成功后由 store 重拉列表。
 */
export default function RuleEditorDrawer({ open, editing, onClose }: RuleEditorDrawerProps) {
  const push = useToastStore((s) => s.push);
  const saveRule = useInterceptConfigStore((s) => s.saveRule);
  const [draft, setDraft] = useState<RuleDraft>(defaultRuleDraft);
  const [saving, setSaving] = useState(false);

  // 打开时按编辑态回填(新建 = 默认值);保存后由 store 回读,这里只在打开瞬间取值
  useEffect(() => {
    if (open) setDraft(editing ? ruleToDraft(editing) : defaultRuleDraft());
  }, [open, editing]);

  const set = (patch: Partial<RuleDraft>) => setDraft((d) => ({ ...d, ...patch }));
  const clientError = validateRuleDraft(draft);
  const patternWarn = draft.matchType === 'regex' && regexNeedsGoSyntax(draft.pattern);

  const handleSave = () => {
    if (clientError || saving) return;
    setSaving(true);
    void saveRule(editing?.id ?? null, draft).then((ok) => {
      setSaving(false);
      if (ok) {
        push(editing ? `规则已更新:${draft.name.trim()}` : `规则已创建:${draft.name.trim()}`, 'success');
        onClose();
      } else {
        push(useInterceptConfigStore.getState().rulesError || '规则保存失败', 'error');
      }
    });
  };

  return (
    <Drawer
      open={open}
      onClose={onClose}
      title={editing ? `编辑规则:${editing.name}` : '新建拦截规则'}
      width="28rem"
    >
      <div className="flex h-full flex-col gap-4">
        <div className="flex-1 space-y-4 overflow-y-auto pr-1">
          <Field label="规则名称">
            <input className="input" placeholder="如:禁止危险删除命令" value={draft.name} onChange={(e) => set({ name: e.target.value })} />
          </Field>

          <Field label="优先级" hint="数值越大越先匹配">
            <input
              className="input"
              type="number"
              value={draft.priority}
              onChange={(e) => set({ priority: Number.parseInt(e.target.value, 10) || 0 })}
            />
          </Field>

          <div className="grid grid-cols-2 gap-3">
            <Field label="匹配目标">
              <Select
                value={draft.matchTarget}
                onChange={(v) => set({ matchTarget: v as MatchTarget })}
                options={[
                  { value: 'tool_name', label: '工具名' },
                  { value: 'tool_input', label: '工具入参' },
                ]}
              />
            </Field>
            <Field label="匹配方式">
              <Select
                value={draft.matchType}
                onChange={(v) => set({ matchType: v as MatchType })}
                options={[
                  { value: 'string', label: '字符串包含' },
                  { value: 'regex', label: '正则表达式' },
                ]}
              />
            </Field>
          </div>

          <Field label="匹配内容">
            <input
              className="input font-mono"
              placeholder={draft.matchType === 'regex' ? '^Bash$' : 'rm -rf'}
              value={draft.pattern}
              onChange={(e) => set({ pattern: e.target.value })}
            />
            {patternWarn && (
              <p className="text-xs text-amber-600 dark:text-amber-400">
                本机 JS 预览无法解析该正则;若为 Go 语法(如 <code className="font-mono">(?i)</code> 内联 flag)可直接保存,合法性由服务端校验。
              </p>
            )}
          </Field>

          <Field label="命中动作">
            <Select
              value={draft.action}
              onChange={(v) => set({ action: v as RuleAction })}
              options={[
                { value: 'deny', label: '拒绝(deny)' },
                { value: 'ask', label: '转人工审批(ask)' },
                { value: 'allow', label: '放行(allow)' },
              ]}
            />
          </Field>

          {draft.action !== 'allow' && (
            <Field label={draft.action === 'deny' ? '拒绝理由(回给模型)' : '转人工提示'}>
              <textarea
                className="input resize-none"
                rows={2}
                placeholder={draft.action === 'deny' ? '操作被安全策略阻止' : '该操作需要人工确认'}
                value={draft.message}
                onChange={(e) => set({ message: e.target.value })}
              />
            </Field>
          )}

          {draft.action === 'ask' && (
            <div className="space-y-3 rounded-lg border border-slate-200 p-3 dark:border-slate-800">
              <div className="flex items-center justify-between">
                <div>
                  <p className="text-sm font-medium text-slate-700 dark:text-slate-200">审批超时</p>
                  <p className="text-xs text-slate-400 dark:text-slate-500">无人处理时的兜底动作</p>
                </div>
                <Switch checked={draft.timeoutEnabled} onChange={(v) => set({ timeoutEnabled: v })} />
              </div>
              {draft.timeoutEnabled && (
                <div className="grid grid-cols-2 gap-3">
                  <Field label="超时(秒)">
                    <input
                      className="input"
                      type="number"
                      min={5}
                      value={draft.timeoutSeconds}
                      onChange={(e) => {
                        const n = Number.parseInt(e.target.value, 10);
                        if (n > 0) set({ timeoutSeconds: n });
                      }}
                    />
                  </Field>
                  <Field label="超时后">
                    <Select
                      value={draft.timeoutAction}
                      onChange={(v) => set({ timeoutAction: v as RuleTimeoutAction })}
                      options={[
                        { value: 'deny', label: '拒绝' },
                        { value: 'allow', label: '放行' },
                      ]}
                    />
                  </Field>
                </div>
              )}
            </div>
          )}

          <div className="flex items-center gap-3">
            <Switch checked={draft.enabled} onChange={(v) => set({ enabled: v })} />
            <span className="cursor-pointer text-sm text-slate-600 dark:text-slate-300">启用该规则</span>
          </div>
        </div>

        <div className="flex justify-end gap-2 border-t border-slate-200 pt-3 dark:border-slate-800">
          <button
            type="button"
            onClick={onClose}
            className="rounded-md border border-slate-300 px-3 py-1.5 text-sm text-slate-600 hover:bg-slate-100 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800"
          >
            取消
          </button>
          <button
            type="button"
            onClick={handleSave}
            disabled={saving || clientError !== ''}
            title={clientError || undefined}
            className="rounded-md bg-emerald-600 px-3 py-1.5 text-sm text-white hover:bg-emerald-500 disabled:opacity-50"
          >
            {saving ? '保存中…' : '保存'}
          </button>
        </div>
      </div>
    </Drawer>
  );
}
