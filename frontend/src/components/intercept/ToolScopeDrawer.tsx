import { useEffect, useState } from 'react';
import { ListFilter } from 'lucide-react';
import Drawer from '@/components/common/Drawer';
import Switch from '@/components/common/Switch';
import { groupScopeTools } from '@/stores/intercept/interceptDomain';
import { useInterceptConfigStore } from '@/stores/useInterceptConfigStore';
import { useToastStore } from '@/stores/useToastStore';
import { useToolsStore } from '@/stores/useToolsStore';

interface ToolScopeDrawerProps {
  open: boolean;
  onClose: () => void;
}

/**
 * 工具拦截范围抽屉(GET/PUT /api/intercept/tool-config):
 * 只有勾选的工具会进入「规则匹配 + 模型兜底」两条链路,不在范围内的工具两者都不介入。
 * 工具清单复用 useToolsStore(GET /api/tools);SDK 工具不入库,由 groupScopeTools 硬编码分组对齐上游。
 */
export default function ToolScopeDrawer({ open, onClose }: ToolScopeDrawerProps) {
  const push = useToastStore((s) => s.push);
  const loadScope = useInterceptConfigStore((s) => s.loadScope);
  const saveScope = useInterceptConfigStore((s) => s.saveScope);
  const tools = useToolsStore((s) => s.items);
  const toolsLoading = useToolsStore((s) => s.loading);
  const loadTools = useToolsStore((s) => s.load);
  const scopeLoading = useInterceptConfigStore((s) => s.scopeLoading);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [saving, setSaving] = useState(false);

  // 打开时:拉当前范围回填勾选 + 拉工具清单(best-effort,失败展示空分组)
  useEffect(() => {
    if (!open) return;
    void loadScope().then(() => {
      setSelected(new Set(useInterceptConfigStore.getState().scopeTools));
    });
    void loadTools();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  const toggle = (key: string, on: boolean) => {
    setSelected((prev) => {
      const next = new Set(prev);
      if (on) next.add(key);
      else next.delete(key);
      return next;
    });
  };

  const handleSave = () => {
    if (saving) return;
    setSaving(true);
    void saveScope([...selected]).then((ok) => {
      setSaving(false);
      if (ok) {
        push(`工具范围已保存(${selected.size} 个工具)`, 'success');
        onClose();
      } else {
        push(useInterceptConfigStore.getState().scopeError || '工具范围保存失败', 'error');
      }
    });
  };

  const groups = groupScopeTools(tools);

  return (
    <Drawer open={open} onClose={onClose} title="工具拦截范围" width="30rem">
      <div className="flex h-full flex-col gap-3">
        <p className="text-xs text-slate-500 dark:text-slate-400">
          勾选需要进入拦截体系的工具;规则匹配与模型兜底共用此范围,未勾选的工具不会被拦截也不转人工。
        </p>
        <div className="flex-1 space-y-5 overflow-y-auto pr-1">
          {(scopeLoading || toolsLoading) && groups.length === 0 ? (
            <p className="py-4 text-sm text-slate-400 dark:text-slate-500">加载中…</p>
          ) : (
            groups.map((g) => (
              <div key={g.label}>
                <p className="mb-2 text-[10px] font-semibold uppercase tracking-wider text-slate-400 dark:text-slate-500">{g.label}</p>
                <div className="space-y-0.5">
                  {g.tools.map((t) => (
                    <div key={t.key} className="flex items-center gap-3 rounded-md px-2 py-1.5 hover:bg-slate-50 dark:hover:bg-slate-800/60">
                      <Switch checked={selected.has(t.key)} onChange={(v) => toggle(t.key, v)} />
                      <label className="min-w-0 flex-1 cursor-pointer" onClick={() => toggle(t.key, !selected.has(t.key))}>
                        <span className="flex items-center gap-1.5">
                          <span className="font-mono text-sm text-slate-800 dark:text-slate-100">{t.key}</span>
                          {t.kind !== 'builtin' && (
                            <span className="rounded border border-slate-200 px-1 py-0 text-[10px] text-slate-500 dark:border-slate-700 dark:text-slate-400">
                              {t.kind}
                            </span>
                          )}
                        </span>
                        {t.description && (
                          <span className="block truncate text-[11px] text-slate-400 dark:text-slate-500">{t.description}</span>
                        )}
                      </label>
                    </div>
                  ))}
                </div>
              </div>
            ))
          )}
        </div>
        <div className="flex items-center justify-between border-t border-slate-200 pt-3 dark:border-slate-800">
          <span className="inline-flex items-center gap-1.5 text-xs text-slate-400 dark:text-slate-500">
            <ListFilter className="h-3.5 w-3.5" />
            已选 {selected.size} 个工具
          </span>
          <div className="flex gap-2">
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
              disabled={saving || scopeLoading || toolsLoading}
              title={scopeLoading || toolsLoading ? '清单加载中…' : undefined}
              className="rounded-md bg-emerald-600 px-3 py-1.5 text-sm text-white hover:bg-emerald-500 disabled:opacity-50"
            >
              {saving ? '保存中…' : '保存'}
            </button>
          </div>
        </div>
      </div>
    </Drawer>
  );
}
