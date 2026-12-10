import { useEffect, useState } from 'react';
import { Cpu } from 'lucide-react';
import SettingsCard, { NumberField, SwitchRow } from './SettingsCard';
import { useSystemSettingsStore } from '@/stores/useSystemSettingsStore';
import { useToastStore } from '@/stores/useToastStore';

// 并发卡:workers(并发工作 agent 数,>0,对之后启动的任务生效)+
// task_concurrency_enabled / task_concurrency_limit(同时运行任务上限,超限排队)。
// PUT /api/settings 可写键(server/server.go putSettings,已核实);worker_pools 高级分配本期裁剪。
export default function ConcurrencyCard() {
  const push = useToastStore((s) => s.push);
  const settings = useSystemSettingsStore((s) => s.settings);
  const saving = useSystemSettingsStore((s) => s.saving);
  const save = useSystemSettingsStore((s) => s.save);

  const [workers, setWorkers] = useState('3');
  const [limit, setLimit] = useState('5');

  useEffect(() => {
    setWorkers(String(settings?.workers ?? 3));
    setLimit(String(settings?.taskConcurrencyLimit ?? 5));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [settings?.workers, settings?.taskConcurrencyLimit]);

  const handleSaveWorkers = () => {
    const n = Number(workers);
    if (!Number.isInteger(n) || n <= 0) {
      push('工作 agent 数必须为正整数', 'error');
      return;
    }
    save({ workers: n })
      .then(() => push('并发工作 agent 数已保存', 'success'))
      .catch(() => push(useSystemSettingsStore.getState().error || '保存失败', 'error'));
  };

  const handleSaveConcurrency = (enabled: boolean, limitValue: string) => {
    const n = Number(limitValue);
    if (enabled && (!Number.isInteger(n) || n <= 0)) {
      push('任务并发上限必须为正整数', 'error');
      return;
    }
    save({ taskConcurrencyEnabled: enabled, taskConcurrencyLimit: enabled ? n : undefined })
      .then(() => push(enabled ? `任务并发上限已设为 ${n}` : '任务并发上限已关闭', 'success'))
      .catch(() => push(useSystemSettingsStore.getState().error || '保存失败', 'error'));
  };

  return (
    <SettingsCard
      title="并发"
      icon={Cpu}
      description="控制同时干活的工作 agent 数量与同时运行的任务数;改动对之后启动的任务生效。"
    >
      {settings && (
        <>
          <div className="flex items-end gap-2">
            <div className="min-w-0 flex-1">
              <NumberField
                label="并发工作 agent 数"
                hint="(默认 3)"
                value={workers}
                min={1}
                disabled={saving}
                onChange={setWorkers}
              />
            </div>
            <button
              type="button"
              className="shrink-0 rounded-md bg-emerald-600 px-3 py-2 text-sm text-white hover:bg-emerald-500 disabled:cursor-not-allowed disabled:opacity-50"
              disabled={saving}
              onClick={handleSaveWorkers}
            >
              保存
            </button>
          </div>
          <div className="border-t border-slate-100 pt-3 dark:border-slate-800">
            <SwitchRow
              label={settings.taskConcurrencyEnabled ? '任务并发上限:已开启' : '任务并发上限:已关闭'}
              hint="同时「运行中」的任务数上限;超限任务自动排队,有空位即启动"
              checked={!!settings.taskConcurrencyEnabled}
              disabled={saving}
              onChange={(v) => handleSaveConcurrency(v, limit)}
            />
            {settings.taskConcurrencyEnabled && (
              <div className="mt-3 flex items-end gap-2">
                <div className="min-w-0 flex-1">
                  <NumberField label="同时运行任务上限" hint="(默认 5)" value={limit} min={1} disabled={saving} onChange={setLimit} />
                </div>
                <button
                  type="button"
                  className="shrink-0 rounded-md border border-slate-300 px-3 py-2 text-sm text-slate-600 hover:bg-slate-100 disabled:cursor-not-allowed disabled:opacity-50 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800"
                  disabled={saving}
                  onClick={() => handleSaveConcurrency(true, limit)}
                >
                  保存上限
                </button>
              </div>
            )}
          </div>
        </>
      )}
    </SettingsCard>
  );
}
