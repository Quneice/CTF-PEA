import { useEffect, useState } from 'react';
import { Ban, Pencil, Plus, Trash2 } from 'lucide-react';
import ConfirmDialog from '@/components/common/ConfirmDialog';
import Drawer from '@/components/common/Drawer';
import EmptyState from '@/components/common/EmptyState';
import Select from '@/components/common/Select';
import Switch from '@/components/common/Switch';
import type { AssetInterceptKind } from '@/lib/types';
import {
  ASSET_KIND_OPTIONS,
  assetKindCls,
  assetKindHint,
  assetKindLabel,
  assetRuleToDraft,
  defaultAssetRuleDraft,
  validateAssetDraft,
  type AssetRule,
  type AssetRuleDraft,
} from '@/stores/intercept/interceptDomain';
import { useInterceptConfigStore } from '@/stores/useInterceptConfigStore';
import { useToastStore } from '@/stores/useToastStore';

/** 类型徽章(cidr sky / fuzzy amber / exact emerald)。 */
function KindBadge({ kind }: { kind: string }) {
  return <span className={`rounded-full border px-2 py-0.5 text-xs ${assetKindCls(kind)}`}>{assetKindLabel(kind)}</span>;
}

/**
 * 资产级拦截规则页(对照上游 system/intercept/assets/page.tsx,387 行,语义对照不抄代码):
 * 全局资产黑名单(精确/模糊 域名·IP·URL + CIDR 网段),独立于工具维度的 /intercept 规则页
 * (两张表两个端点:asset-intercept vs intercept)。表 + 新建编辑抽屉 + 删除确认;
 * 内置规则(builtin)带标记,可停用/编辑/删除(server: built-in rules are deletable too,与上游一致无行内拦截)。
 */
export default function InterceptAssetsPage() {
  const push = useToastStore((s) => s.push);
  const assetRules = useInterceptConfigStore((s) => s.assetRules);
  const assetLoading = useInterceptConfigStore((s) => s.assetLoading);
  const assetError = useInterceptConfigStore((s) => s.assetError);
  const loadAssetRules = useInterceptConfigStore((s) => s.loadAssetRules);
  const saveAssetRule = useInterceptConfigStore((s) => s.saveAssetRule);
  const deleteAssetRule = useInterceptConfigStore((s) => s.deleteAssetRule);
  const toggleAssetRule = useInterceptConfigStore((s) => s.toggleAssetRule);

  const [drawerOpen, setDrawerOpen] = useState(false);
  const [editing, setEditing] = useState<AssetRule | null>(null);
  const [draft, setDraft] = useState<AssetRuleDraft>(defaultAssetRuleDraft);
  const [saving, setSaving] = useState(false);
  const [pendingDelete, setPendingDelete] = useState<AssetRule | null>(null);

  useEffect(() => {
    void loadAssetRules();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const set = (patch: Partial<AssetRuleDraft>) => setDraft((d) => ({ ...d, ...patch }));

  const openNew = () => {
    setEditing(null);
    setDraft(defaultAssetRuleDraft());
    setDrawerOpen(true);
  };

  const openEdit = (rule: AssetRule) => {
    setEditing(rule);
    setDraft(assetRuleToDraft(rule));
    setDrawerOpen(true);
  };

  const clientError = validateAssetDraft(draft);
  const placeholder = ASSET_KIND_OPTIONS.find((o) => o.value === draft.kind)?.placeholder ?? '';

  const handleSave = () => {
    if (clientError || saving) return;
    setSaving(true);
    void saveAssetRule(editing?.id ?? null, draft).then((ok) => {
      setSaving(false);
      if (ok) {
        push(editing ? '资产规则已更新' : '资产规则已创建', 'success');
        setDrawerOpen(false);
      } else {
        push(useInterceptConfigStore.getState().assetError || '资产规则保存失败', 'error');
      }
    });
  };

  const handleToggle = (rule: AssetRule) => {
    void toggleAssetRule(rule).then((ok) => {
      if (!ok) push(useInterceptConfigStore.getState().assetError || '规则开关更新失败', 'error');
    });
  };

  const handleDelete = () => {
    const rule = pendingDelete;
    setPendingDelete(null);
    if (!rule) return;
    void deleteAssetRule(rule.id).then((ok) => {
      if (ok) push(`已删除规则:${rule.pattern}`, 'success');
      else push(useInterceptConfigStore.getState().assetError || '资产规则删除失败', 'error');
    });
  };

  return (
    <div className="mx-auto flex w-full max-w-7xl flex-col gap-4 p-4 sm:p-6">
      {/* 头部 */}
      <div className="flex items-center gap-2.5">
        <Ban className="h-5 w-5 shrink-0 text-slate-400 dark:text-slate-500" />
        <div>
          <h1 className="text-base font-semibold text-slate-800 dark:text-slate-100">资产拦截规则</h1>
          <p className="text-xs text-slate-400 dark:text-slate-500">按域名 / IP / URL / 网段拦截目标资产;与工具维度的拦截规则相互独立</p>
        </div>
      </div>

      <div className="flex items-center justify-between gap-3">
        <p className="text-xs text-slate-400 dark:text-slate-500">内置规则由系统预置(带「内置」标记),与用户规则一样可停用/编辑/删除</p>
        <button
          type="button"
          onClick={openNew}
          className="inline-flex shrink-0 items-center gap-1 rounded-md bg-emerald-600 px-3 py-1.5 text-sm text-white hover:bg-emerald-500"
        >
          <Plus className="h-4 w-4" />
          新建规则
        </button>
      </div>

      {assetError && (
        <p className="text-sm text-red-500">
          {assetError}
          <button type="button" onClick={() => void loadAssetRules()} className="ml-2 underline">
            重试
          </button>
        </p>
      )}

      <div className="overflow-x-auto rounded-xl border border-slate-200 bg-white dark:border-slate-800 dark:bg-slate-900">
        {assetLoading && assetRules.length === 0 ? (
          <div className="py-12 text-center text-sm text-slate-500">加载中…</div>
        ) : assetRules.length === 0 ? (
          <div className="p-6">
            <EmptyState
              icon={Ban}
              title="暂无资产拦截规则"
              hint="添加域名 / IP / URL / 网段规则,任务触达这些资产时被拦截。"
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
                <th className="w-32 px-4 py-2.5 font-medium">类型</th>
                <th className="px-4 py-2.5 font-medium">匹配内容</th>
                <th className="px-4 py-2.5 font-medium">备注</th>
                <th className="w-16 px-4 py-2.5 text-center font-medium">启用</th>
                <th className="w-20 px-4 py-2.5 text-right font-medium">操作</th>
              </tr>
            </thead>
            <tbody>
              {assetRules.map((rule) => (
                <tr
                  key={rule.id}
                  className={`border-b border-slate-100 last:border-0 dark:border-slate-800/60 ${rule.enabled ? '' : 'opacity-40'}`}
                >
                  <td className="px-4 py-2.5">
                    <KindBadge kind={rule.kind} />
                  </td>
                  <td className="max-w-[280px] px-4 py-2.5">
                    <code className="block truncate rounded bg-slate-100 px-1.5 py-0.5 font-mono text-xs dark:bg-slate-800">{rule.pattern}</code>
                  </td>
                  <td className="px-4 py-2.5 text-slate-500 dark:text-slate-400">
                    <div className="flex items-center gap-1.5">
                      {rule.builtin && (
                        <span className="shrink-0 rounded border border-slate-200 px-1 py-0 text-[10px] text-slate-500 dark:border-slate-700 dark:text-slate-400">
                          内置
                        </span>
                      )}
                      <span className="truncate">{rule.note}</span>
                    </div>
                  </td>
                  <td className="px-4 py-2.5 text-center">
                    <Switch checked={rule.enabled} onChange={() => handleToggle(rule)} />
                  </td>
                  <td className="px-4 py-2.5">
                    <div className="flex items-center justify-end gap-1">
                      <button
                        type="button"
                        aria-label={`编辑 ${rule.pattern}`}
                        onClick={() => openEdit(rule)}
                        className="rounded-md border border-slate-200 p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-600 dark:border-slate-800 dark:hover:bg-slate-800"
                      >
                        <Pencil className="h-3.5 w-3.5" />
                      </button>
                      <button
                        type="button"
                        aria-label={`删除 ${rule.pattern}`}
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

      {/* 新建/编辑抽屉 */}
      <Drawer open={drawerOpen} onClose={() => setDrawerOpen(false)} title={editing ? `编辑规则:${editing.pattern}` : '新建资产拦截规则'} width="28rem">
        <div className="flex h-full flex-col gap-4">
          <div className="flex-1 space-y-4 overflow-y-auto pr-1">
            <div className="grid gap-1.5">
              <label className="text-xs font-medium text-slate-500 dark:text-slate-400">匹配类型</label>
              <Select
                value={draft.kind}
                onChange={(v) => set({ kind: v as AssetInterceptKind })}
                options={ASSET_KIND_OPTIONS.map((o) => ({ value: o.value, label: `${o.group} · ${o.label}` }))}
              />
            </div>

            <div className="grid gap-1.5">
              <label className="text-xs font-medium text-slate-500 dark:text-slate-400">匹配内容</label>
              <input
                className="input font-mono"
                placeholder={placeholder}
                value={draft.pattern}
                onChange={(e) => set({ pattern: e.target.value })}
              />
              <p className="text-xs text-slate-400 dark:text-slate-500">{assetKindHint(draft.kind)}</p>
            </div>

            <div className="grid gap-1.5">
              <label className="text-xs font-medium text-slate-500 dark:text-slate-400">备注</label>
              <textarea
                className="input resize-none"
                rows={2}
                placeholder="为什么拦/放这条(仅自用备注)"
                value={draft.note}
                onChange={(e) => set({ note: e.target.value })}
              />
            </div>

            <div className="flex items-center gap-3">
              <Switch checked={draft.enabled} onChange={(v) => set({ enabled: v })} />
              <span className="cursor-pointer text-sm text-slate-600 dark:text-slate-300">启用该规则</span>
            </div>
          </div>

          <div className="flex justify-end gap-2 border-t border-slate-200 pt-3 dark:border-slate-800">
            <button
              type="button"
              onClick={() => setDrawerOpen(false)}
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

      {/* 删除确认 */}
      <ConfirmDialog
        open={pendingDelete !== null}
        danger
        title={`删除规则「${pendingDelete?.pattern ?? ''}」`}
        message="删除后该资产规则立即失效。"
        onConfirm={handleDelete}
        onCancel={() => setPendingDelete(null)}
      />
    </div>
  );
}
