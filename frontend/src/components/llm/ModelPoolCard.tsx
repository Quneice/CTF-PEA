import { useEffect, useState } from 'react';
import { RefreshCw, Zap } from 'lucide-react';
import Switch from '@/components/common/Switch';
import { useLlmSettingsStore } from '@/stores/useLlmSettingsStore';
import { useSystemSettingsStore } from '@/stores/useSystemSettingsStore';

const STATE_META: Record<string, { label: string; cls: string; hint: string }> = {
  ok: {
    label: '正常',
    cls: 'bg-emerald-500/10 text-emerald-600 dark:text-emerald-400',
    hint: '链路健康',
  },
  degraded: {
    label: '降级',
    cls: 'bg-amber-500/10 text-amber-600 dark:text-amber-400',
    hint: '有失败但未熔断,仍在链上',
  },
  tripped: {
    label: '已熔断',
    cls: 'bg-red-500/10 text-red-600 dark:text-red-400',
    hint: '连续失败触发熔断,暂不入链',
  },
};

function cooldownText(secs: number): string {
  if (secs <= 0) return '';
  if (secs < 60) return `${secs}s`;
  if (secs < 3600) return `${Math.ceil(secs / 60)}min`;
  return `${Math.ceil(secs / 3600)}h`;
}

// 模型池(轮询/故障转移)卡(Task 24 吸收上游 PoolSheet):
// 开关走 PUT /api/settings(复用 useSystemSettingsStore,服务端把 llm_pool_* 放在大 settings);
// 链路与熔断状态走 GET /api/llm/pool(10s 轮询,沿用上游 PoolSheet 节奏),
// 熔断恢复走 POST /api/llm/pool/reset{id}(0 = 全部)。成员顺位 = profile 的 priority
// (在「配置」分区编辑),排除成员 = pool_exclude。
export default function ModelPoolCard() {
  const { pool, poolLoading, poolError, loadPool, resetPool } = useLlmSettingsStore();
  const settings = useSystemSettingsStore((s) => s.settings);
  const saveSettings = useSystemSettingsStore((s) => s.save);
  const loadSettings = useSystemSettingsStore((s) => s.load);
  const [resetting, setResetting] = useState(false);

  useEffect(() => {
    void loadPool();
  }, [loadPool]);

  // 池开关存放在系统设置大 JSON(llm_pool_*);仅在还没拉过设置时补一次
  useEffect(() => {
    if (!settings) void loadSettings();
  }, [loadSettings, settings]);

  // 链路状态 10s 轮询(上游 PoolSheet 同款节奏)
  useEffect(() => {
    const timer = setInterval(() => void loadPool(), 10_000);
    return () => clearInterval(timer);
  }, [loadPool]);

  const poolOn = settings?.llmPoolEnabled ?? false;
  const bindFallback = settings?.llmPoolBindFallback ?? false;
  const chain = pool?.chain ?? [];
  const tripped = chain.filter((m) => m.state === 'tripped');

  const togglePool = (on: boolean) => void saveSettings({ llmPoolEnabled: on });
  const toggleBindFallback = (on: boolean) => void saveSettings({ llmPoolBindFallback: on });

  const onReset = async (id?: string) => {
    setResetting(true);
    await resetPool(id);
    setResetting(false);
  };

  return (
    <section className="rounded-xl border border-slate-200 bg-white p-4 dark:border-slate-800 dark:bg-slate-900">
      <div className="mb-3 flex items-start gap-2">
        <Zap className="mt-0.5 size-4 shrink-0 text-emerald-600 dark:text-emerald-400" />
        <div className="min-w-0 flex-1">
          <h2 className="text-sm font-semibold text-slate-800 dark:text-slate-100">模型池(轮询 / 故障转移)</h2>
          <p className="mt-0.5 text-xs text-slate-500 dark:text-slate-400">
            开启后,全局激活配置不可用时自动切到链上的下一个配置。顺位按配置的「优先级」排,勾选「排除轮询」的配置不入链。
          </p>
        </div>
        <button
          type="button"
          title="刷新状态"
          onClick={() => void loadPool()}
          className="rounded p-1.5 text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800"
        >
          <RefreshCw className={`size-4 ${poolLoading ? 'animate-spin' : ''}`} />
        </button>
      </div>

      <div className="space-y-2">
        <div className="flex items-center justify-between gap-4">
          <div className="min-w-0">
            <p className="text-sm text-slate-700 dark:text-slate-200">启用轮询</p>
            <p className="text-xs text-slate-500 dark:text-slate-400">激活配置失败时按优先级依次尝试链上其他配置</p>
          </div>
          <Switch checked={poolOn} onChange={togglePool} />
        </div>
        <div className="flex items-center justify-between gap-4">
          <div className="min-w-0">
            <p className="text-sm text-slate-700 dark:text-slate-200">绑定配置失败也兜底回轮询链</p>
            <p className="text-xs text-slate-500 dark:text-slate-400">
              仅轮询开启时有意义;关闭时被任务/会话绑定的配置失败会硬报错(默认)
            </p>
          </div>
          <Switch checked={bindFallback} disabled={!poolOn} onChange={toggleBindFallback} />
        </div>
      </div>

      {poolError && <p className="text-xs text-red-500">{poolError}</p>}

      <div className="mt-1 space-y-1.5">
        <div className="flex items-center justify-between text-xs text-slate-500 dark:text-slate-400">
          <span>链路顺序({chain.length} 个配置)</span>
          {tripped.length > 0 && (
            <button
              type="button"
              disabled={resetting}
              onClick={() => void onReset()}
              className="rounded-md border border-slate-300 px-2 py-0.5 text-xs text-slate-600 hover:bg-slate-100 disabled:opacity-50 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800"
            >
              全部立即恢复({tripped.length} 个熔断)
            </button>
          )}
        </div>
        {chain.length === 0 ? (
          <p className="rounded-lg border border-dashed border-slate-300 px-3 py-4 text-center text-xs text-slate-500 dark:border-slate-700 dark:text-slate-400">
            还没有配置。先在「配置」分区新建 LLM 配置。
          </p>
        ) : (
          <ul className="divide-y divide-slate-100 rounded-lg border border-slate-200 dark:divide-slate-800 dark:border-slate-800">
            {chain.map((m, i) => {
              const meta = STATE_META[m.state] ?? STATE_META.ok;
              const cd = cooldownText(m.cooldownSecs);
              return (
                <li key={m.profileId} className="flex items-center justify-between gap-2 px-3 py-2">
                  <div className="flex min-w-0 items-center gap-2">
                    <span className="w-4 shrink-0 text-right text-xs text-slate-400 dark:text-slate-500">{i + 1}</span>
                    <div className="min-w-0">
                      <div className="flex items-center gap-1.5">
                        <span className="truncate text-sm text-slate-700 dark:text-slate-200">{m.name}</span>
                        {m.active && (
                          <span className="rounded-full bg-emerald-500/10 px-1.5 py-0.5 text-xs text-emerald-600 dark:text-emerald-400">
                            激活
                          </span>
                        )}
                        {m.excluded && (
                          <span className="rounded-full bg-slate-500/10 px-1.5 py-0.5 text-xs text-slate-500 dark:text-slate-400">
                            已排除
                          </span>
                        )}
                      </div>
                      <p className="truncate text-xs text-slate-500 dark:text-slate-400">
                        {m.model} · 优先级 {m.priority}
                        {m.lastError && ` · ${m.lastError}`}
                      </p>
                    </div>
                  </div>
                  <div className="flex shrink-0 items-center gap-2">
                    {cd && <span className="text-xs text-slate-400 dark:text-slate-500">冷却 {cd}</span>}
                    <span className="flex items-center gap-1 rounded-full px-2 py-0.5 text-xs" title={meta.hint}>
                      <span className={`rounded-full px-1.5 py-0.5 ${meta.cls}`}>{meta.label}</span>
                    </span>
                    {m.state === 'tripped' && (
                      <button
                        type="button"
                        disabled={resetting}
                        title="立即恢复"
                        onClick={() => void onReset(m.profileId)}
                        className="rounded-md border border-slate-300 px-2 py-0.5 text-xs text-slate-600 hover:bg-slate-100 disabled:opacity-50 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800"
                      >
                        立即恢复
                      </button>
                    )}
                  </div>
                </li>
              );
            })}
          </ul>
        )}
      </div>
    </section>
  );
}
