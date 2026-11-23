import { useEffect, useState } from 'react';
import { RotateCcw, Save } from 'lucide-react';
import {
  useLlmSettingsStore,
  type LlmRetryPolicy,
  type RetryRule,
} from '@/stores/useLlmSettingsStore';

const ZERO_POLICY: LlmRetryPolicy = {
  connect: { attempts: 0, intervalMs: 0 },
  empty: { attempts: 0, intervalMs: 0 },
  stream: { attempts: 0, intervalMs: 0 },
  breaker: { attempts: 0, intervalMs: 0 },
  intent: { attempts: 0, intervalMs: 0 },
};

// 五层重试说明(语义对照上游 retry.tsx RETRY_LAYERS,文案中文化收窄):
// 次数:空(0)= 内置默认 | -1 = 关闭该层 | >0 = 该次数;间隔:0 = 默认指数退避 | >0 = 固定毫秒。
interface LayerMeta {
  key: keyof LlmRetryPolicy;
  title: string;
  where: string;
  trigger: string;
  defAttempts: string;
  defInterval: string;
}

const LAYERS: LayerMeta[] = [
  {
    key: 'connect',
    title: '建连重试',
    where: 'SDK 建连(流开始前)',
    trigger: '连接重置 / 超时 / 429 / 5xx',
    defAttempts: '默认 3 次',
    defInterval: '默认指数退避',
  },
  {
    key: 'empty',
    title: '空响应重试',
    where: 'SDK 完成回调',
    trigger: '完成但无内容块(仅 openai 格式)',
    defAttempts: '默认 2 次',
    defInterval: '默认指数退避',
  },
  {
    key: 'stream',
    title: '断流重放',
    where: '同 provider 安全窗口',
    trigger: '未交付输出前的断流',
    defAttempts: '默认 2 次',
    defInterval: '默认 0.5s 起指数(封顶 4s)',
  },
  {
    key: 'breaker',
    title: '轮询熔断',
    where: '进程级熔断器',
    trigger: '连续瞬时失败(-1 = 瞬时失败不熔断)',
    defAttempts: '默认 3 次',
    defInterval: '默认 1/5/30min 梯度',
  },
  {
    key: 'intent',
    title: '意图重跑',
    where: 'worker 整条意图',
    trigger: 'worker 以 model_error 收场',
    defAttempts: '默认 2 次',
    defInterval: '默认固定 3s',
  },
];

// 全局重试策略卡(Task 24 吸收上游 RetryPolicyPanel):
// GET/POST /api/llm/retry-policy;全 0 = 全走内置默认。服务端会 clamp
// (次数 [-1,20]、间隔 [0,1h]),保存后以响应回填。
export default function RetryPolicyCard() {
  const { retryPolicy, retryError, retrySaving, loadRetryPolicy, saveRetryPolicy } = useLlmSettingsStore();
  const [draft, setDraft] = useState<LlmRetryPolicy>(ZERO_POLICY);
  const [saved, setSaved] = useState(false);

  useEffect(() => {
    void loadRetryPolicy();
  }, [loadRetryPolicy]);

  // 服务端已存策略到达后回填草稿(编辑中途的本地改动不被覆盖——只在 null→值 时灌一次)
  useEffect(() => {
    if (retryPolicy) setDraft(retryPolicy);
  }, [retryPolicy]);

  const setRule = (key: keyof LlmRetryPolicy, field: keyof RetryRule, value: string) => {
    const n = value.trim() === '' ? 0 : Number(value);
    if (!Number.isFinite(n)) return;
    setDraft((d) => ({ ...d, [key]: { ...d[key], [field]: Math.trunc(n) } }));
    setSaved(false);
  };

  const onSave = async () => {
    if (await saveRetryPolicy(draft)) setSaved(true);
  };

  return (
    <section className="rounded-xl border border-slate-200 bg-white p-4 dark:border-slate-800 dark:bg-slate-900">
      <div className="mb-3 flex items-start gap-2">
        <RotateCcw className="mt-0.5 size-4 shrink-0 text-emerald-600 dark:text-emerald-400" />
        <div className="min-w-0 flex-1">
          <h2 className="text-sm font-semibold text-slate-800 dark:text-slate-100">重试策略(全局五层)</h2>
          <p className="mt-0.5 text-xs text-slate-500 dark:text-slate-400">
            留空/0 = 用内置默认;-1 = 关闭该层重试(仅次数);间隔 0 = 默认指数退避,&gt;0 = 固定毫秒。
            前三层(建连/空响应/断流)是端点参数,保存后 provider 立即重建生效。
          </p>
        </div>
      </div>

      <div className="space-y-2">
        <div className="hidden grid-cols-12 gap-2 px-1 text-xs text-slate-400 dark:text-slate-500 md:grid">
          <span className="col-span-4">层</span>
          <span className="col-span-4">触发场景</span>
          <span className="col-span-2 text-center">次数</span>
          <span className="col-span-2 text-center">间隔(ms)</span>
        </div>
        {LAYERS.map((l) => {
          const rule = draft[l.key];
          return (
            <div
              key={l.key}
              className="grid grid-cols-1 items-center gap-2 rounded-lg border border-slate-200 px-3 py-2 md:grid-cols-12 dark:border-slate-800"
            >
              <div className="md:col-span-4">
                <p className="text-sm text-slate-700 dark:text-slate-200">{l.title}</p>
                <p className="text-xs text-slate-400 dark:text-slate-500">{l.where}</p>
              </div>
              <div className="text-xs text-slate-500 md:col-span-4 dark:text-slate-400">
                {l.trigger}
                <span className="ml-1 text-slate-400 dark:text-slate-500">
                  ({l.defAttempts}
                  {l.defInterval ? ` · ${l.defInterval}` : ''})
                </span>
              </div>
              <div className="md:col-span-2">
                <input
                  className="input"
                  type="number"
                  value={rule.attempts === 0 ? '' : rule.attempts}
                  placeholder="默认"
                  onChange={(e) => setRule(l.key, 'attempts', e.target.value)}
                />
              </div>
              <div className="md:col-span-2">
                <input
                  className="input"
                  type="number"
                  value={rule.intervalMs === 0 ? '' : rule.intervalMs}
                  placeholder="默认"
                  onChange={(e) => setRule(l.key, 'intervalMs', e.target.value)}
                />
              </div>
            </div>
          );
        })}
      </div>

      {(retryError || saved) && (
        <div className="text-xs">
          {retryError && <p className="text-red-500">{retryError}</p>}
          {saved && <p className="text-emerald-600 dark:text-emerald-400">已保存(越界值已按服务端上限收敛)</p>}
        </div>
      )}

      <div className="flex justify-end">
        <button
          type="button"
          disabled={retrySaving}
          onClick={() => void onSave()}
          className="flex items-center gap-1.5 rounded-md bg-emerald-600 px-3 py-1.5 text-xs text-white hover:bg-emerald-500 disabled:opacity-50"
        >
          <Save className="size-3.5" />
          {retrySaving ? '保存中…' : '保存重试策略'}
        </button>
      </div>
    </section>
  );
}
