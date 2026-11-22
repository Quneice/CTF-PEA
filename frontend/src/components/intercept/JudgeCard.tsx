import { useEffect, useState } from 'react';
import { Bot, PlugZap, RefreshCw } from 'lucide-react';
import Select from '@/components/common/Select';
import Switch from '@/components/common/Switch';
import { fmtTokens, type JudgeConfigView } from '@/stores/intercept/interceptDomain';
import { useInterceptConfigStore } from '@/stores/useInterceptConfigStore';
import { useLlmSettingsStore } from '@/stores/useLlmSettingsStore';
import { useToastStore } from '@/stores/useToastStore';

/** 统计数字块(标签 + 数值)。 */
function JudgeStat({ label, value }: { label: string; value: string }) {
  return (
    <div className="rounded-lg border border-slate-200 px-3 py-2 dark:border-slate-800">
      <p className="text-[10px] text-slate-400 dark:text-slate-500">{label}</p>
      <p className="mt-0.5 text-lg font-semibold tabular-nums text-slate-800 dark:text-slate-100">{value}</p>
    </div>
  );
}

/** 纯 div 迷你柱图(近 30 天每日输入+输出 token),免图表库依赖。 */
function JudgeSparkbars() {
  const daily = useInterceptConfigStore((s) => s.usage?.daily ?? []);
  const max = Math.max(1, ...daily.map((d) => d.inputTokens + d.outputTokens));
  return (
    <div className="flex h-16 items-end gap-0.5">
      {daily.map((d) => {
        const total = d.inputTokens + d.outputTokens;
        const h = Math.max(2, Math.round((total / max) * 100));
        return (
          <div
            key={d.date}
            title={`${d.date}:${d.calls} 次 / ${fmtTokens(total)} tokens`}
            className="min-w-[2px] flex-1 rounded-sm bg-emerald-500/60 hover:bg-emerald-500"
            style={{ height: `${h}%` }}
          />
        );
      })}
    </div>
  );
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

/** 数字输入(空/非法输入不改值)。 */
function NumberInput({ value, onCommit, min, max, step }: { value: number; onCommit: (n: number) => void; min?: number; max?: number; step?: number }) {
  const [text, setText] = useState(String(value));
  useEffect(() => setText(String(value)), [value]);
  return (
    <input
      className="input"
      type="number"
      min={min}
      max={max}
      step={step}
      value={text}
      onChange={(e) => {
        setText(e.target.value);
        const n = Number(e.target.value);
        if (Number.isFinite(n) && (min === undefined || n >= min) && (max === undefined || n <= max)) onCommit(n);
      }}
    />
  );
}

/**
 * LLM 兜底审批卡(GET/PUT /api/intercept/judge + GET /api/intercept/judge/usage?days=30):
 * 启用条 / 累计用量磁贴 + 近 30 天柱图 / 提示词编辑(恢复内置模板 = PUT 空 prompt 后回读)/
 * 判定参数(profile 下拉 + 连通测试 + 重试/失败策略 + 待审批超时)。profile 清单与连通测试
 * 复用 Phase 1 useLlmSettingsStore(GET /api/llm/profiles + POST /api/llm/test)。
 */
export default function JudgeCard() {
  const push = useToastStore((s) => s.push);
  const judge = useInterceptConfigStore((s) => s.judge);
  const judgeLoading = useInterceptConfigStore((s) => s.judgeLoading);
  const judgeSaving = useInterceptConfigStore((s) => s.judgeSaving);
  const judgeError = useInterceptConfigStore((s) => s.judgeError);
  const usage = useInterceptConfigStore((s) => s.usage);
  const loadJudge = useInterceptConfigStore((s) => s.loadJudge);
  const saveJudge = useInterceptConfigStore((s) => s.saveJudge);
  const restoreJudgePrompt = useInterceptConfigStore((s) => s.restoreJudgePrompt);
  const loadJudgeUsage = useInterceptConfigStore((s) => s.loadJudgeUsage);
  const profiles = useLlmSettingsStore((s) => s.profiles);
  const loadProfiles = useLlmSettingsStore((s) => s.load);

  // 本地编辑副本:store 只在 load/save 回读时变化,直接跟随引用即可(编辑期 store 不动)
  const [cfg, setCfg] = useState<JudgeConfigView | null>(null);
  const [testing, setTesting] = useState(false);

  useEffect(() => {
    void loadJudge();
    void loadProfiles();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    setCfg(judge);
  }, [judge]);

  // 开启后(含初次加载读到 true)拉取审批用量统计
  useEffect(() => {
    if (cfg?.enabled) void loadJudgeUsage();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [cfg?.enabled]);

  if (judgeLoading && !cfg) {
    return <p className="text-sm text-slate-400 dark:text-slate-500">加载中…</p>;
  }
  if (!cfg) {
    return <p className="text-sm text-red-500">兜底审批配置加载失败:{judgeError ?? "未知错误"}</p>;
  }

  const patch = (p: Partial<JudgeConfigView>) => setCfg((c) => (c ? { ...c, ...p } : c));
  // profileId=0 跟随激活/默认配置:测试按钮与 jev 置信度回退到 is_default profile(上游同款;无默认则不显示)
  const selectedProfile = cfg.profileId
    ? profiles.find((p) => p.id === String(cfg.profileId))
    : profiles.find((p) => p.isDefault);
  const selectedIsJev = selectedProfile?.format === 'jev';

  const handleTest = () => {
    if (!selectedProfile || testing) return;
    setTesting(true);
    // 复用 Phase 1 test action:已存 profile 带 id,api_key 留空由服务端取库内 key
    void useLlmSettingsStore
      .getState()
      .test({
        id: selectedProfile.id,
        name: selectedProfile.name,
        format: selectedProfile.format,
        model: selectedProfile.model,
        baseUrl: selectedProfile.baseUrl,
        apiKey: '',
        hasStoredKey: true,
      })
      .then((ok) => {
        setTesting(false);
        if (ok) push(`连通正常:${selectedProfile.name}`, 'success');
        else push(useLlmSettingsStore.getState().error || '连通测试失败', 'error');
      });
  };

  const handleSave = () => {
    void saveJudge(cfg).then((ok) => {
      if (ok) push('兜底审批配置已保存', 'success');
      else push(useInterceptConfigStore.getState().judgeError || '兜底审批配置保存失败', 'error');
    });
  };

  const handleRestorePrompt = () => {
    // 其余字段按当前(含未保存)配置回传,只重置提示词
    void restoreJudgePrompt(cfg).then((ok) => {
      if (ok) push('已恢复内置提示词', 'success');
      else push(useInterceptConfigStore.getState().judgeError || '恢复失败', 'error');
    });
  };

  return (
    <div className="flex flex-col gap-4">
      {/* 启用开关 —— 独立高亮条 */}
      <div
        className={`flex items-center justify-between gap-3 rounded-lg border px-4 py-3 ${
          cfg.enabled ? 'border-emerald-500/50 bg-emerald-500/5' : 'border-slate-200 bg-slate-50 dark:border-slate-800 dark:bg-slate-900'
        }`}
      >
        <div className="flex items-center gap-2.5">
          <Bot className={`h-5 w-5 shrink-0 ${cfg.enabled ? 'text-emerald-600 dark:text-emerald-400' : 'text-slate-400 dark:text-slate-500'}`} />
          <div>
            <p className="text-sm font-semibold text-slate-800 dark:text-slate-100">LLM 兜底审批</p>
            <p className="mt-0.5 text-xs text-slate-500 dark:text-slate-400">
              工具调用未命中任何规则时交由模型判定;关闭后直接按「失败时动作」处理,不产生额外 token 消耗。
            </p>
          </div>
        </div>
        <div className="flex shrink-0 items-center gap-2">
          <span className="text-xs text-slate-400 dark:text-slate-500">{cfg.enabled ? '已开启' : '已关闭'}</span>
          <Switch checked={cfg.enabled} onChange={(v) => patch({ enabled: v })} />
        </div>
      </div>

      {/* 审批 token 用量(累计,独立账本 worker='judge') */}
      {cfg.enabled && usage && (
        <div className="rounded-xl border border-slate-200 p-4 dark:border-slate-800">
          <div className="mb-3 flex items-center justify-between">
            <div>
              <p className="text-sm font-medium text-slate-700 dark:text-slate-200">兜底审批用量</p>
              <p className="text-xs text-slate-400 dark:text-slate-500">累计消耗(独立于各模型配置的统计);柱图为近 30 天每日输入+输出</p>
            </div>
            <button
              type="button"
              onClick={() => void loadJudgeUsage()}
              className="inline-flex items-center gap-1 rounded-md border border-slate-300 px-2 py-1 text-xs text-slate-600 hover:bg-slate-100 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800"
            >
              <RefreshCw className="h-3 w-3" />
              刷新
            </button>
          </div>
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-5">
            <JudgeStat label="调用次数" value={usage.calls.toLocaleString()} />
            <JudgeStat label="输入 tokens" value={fmtTokens(usage.inputTokens)} />
            <JudgeStat label="输出 tokens" value={fmtTokens(usage.outputTokens)} />
            <JudgeStat label="缓存读取" value={fmtTokens(usage.cacheReadTokens)} />
            <JudgeStat label="缓存写入" value={fmtTokens(usage.cacheWriteTokens)} />
          </div>
          {usage.daily.length > 0 && (
            <div className="mt-4">
              <p className="mb-2 text-[10px] uppercase tracking-wider text-slate-400 dark:text-slate-500">近 30 天每日消耗</p>
              <JudgeSparkbars />
            </div>
          )}
        </div>
      )}

      {cfg.enabled && (
        <div className="grid gap-4 lg:grid-cols-5">
          {/* 左:提示词编辑器 */}
          <div className="flex flex-col gap-2 rounded-xl border border-slate-200 p-4 lg:col-span-3 dark:border-slate-800">
            <div className="flex items-center justify-between">
              <div>
                <p className="text-sm font-medium text-slate-700 dark:text-slate-200">判定提示词</p>
                <p className="text-xs text-slate-400 dark:text-slate-500">模型按此提示词输出裁决;清空保存即恢复内置模板</p>
              </div>
              <button
                type="button"
                onClick={handleRestorePrompt}
                disabled={judgeSaving}
                className="rounded-md border border-slate-300 px-2 py-1 text-xs text-slate-600 hover:bg-slate-100 disabled:opacity-50 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800"
              >
                恢复内置提示词
              </button>
            </div>
            <textarea
              className="input flex-1 resize-none font-mono text-xs leading-relaxed"
              rows={18}
              spellCheck={false}
              value={cfg.prompt}
              onChange={(e) => patch({ prompt: e.target.value })}
              placeholder="判定提示词(留空保存 = 使用内置模板)"
            />
            <p className="text-right text-[11px] text-slate-400 dark:text-slate-500">{cfg.prompt.length} 字符</p>
          </div>

          {/* 右:判定参数 */}
          <div className="space-y-5 rounded-xl border border-slate-200 p-4 lg:col-span-2 dark:border-slate-800">
            <div className="space-y-4">
              <p className="text-[10px] font-semibold uppercase tracking-wider text-slate-400 dark:text-slate-500">判定模型</p>
              <Field label="模型配置">
                <div className="flex items-center gap-2">
                  <div className="min-w-0 flex-1">
                    <Select
                      value={String(cfg.profileId || 0)}
                      onChange={(v) => patch({ profileId: Number(v) })}
                      options={[
                        { value: '0', label: '跟随激活 / 默认配置' },
                        ...profiles.map((p) => ({
                          value: p.id,
                          label: `${p.name}(${p.model})${p.format === 'jev' ? ' · Jev' : ''}`,
                        })),
                      ]}
                    />
                  </div>
                  {selectedProfile && (
                    <button
                      type="button"
                      onClick={handleTest}
                      disabled={testing}
                      className="inline-flex shrink-0 items-center gap-1 rounded-md border border-slate-300 px-2.5 py-2 text-xs text-slate-600 hover:bg-slate-100 disabled:opacity-50 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800"
                    >
                      <PlugZap className={`h-3.5 w-3.5 ${testing ? 'animate-pulse' : ''}`} />
                      {testing ? '测试中…' : '测试连通'}
                    </button>
                  )}
                </div>
                <p className="text-xs text-slate-400 dark:text-slate-500">0 = 跟随激活/默认模型;仅勾选的配置参与兜底判定。</p>
              </Field>
              {selectedIsJev && (
                <Field label="置信度阈值(Jev)" hint="低于阈值的裁决回落为转人工;0 到 1">
                  <NumberInput value={cfg.confidenceThreshold} min={0} max={1} step={0.01} onCommit={(n) => patch({ confidenceThreshold: n })} />
                </Field>
              )}
              <Field label="判定超时(秒)">
                <NumberInput value={cfg.timeoutSeconds} min={1} onCommit={(n) => patch({ timeoutSeconds: Math.max(1, Math.round(n)) })} />
              </Field>
              <Field label="重试次数" hint="判定失败/输出无效时的额外尝试次数(0 = 不重试)">
                <NumberInput value={cfg.retryCount} min={0} max={20} step={1} onCommit={(n) => patch({ retryCount: Math.round(n) })} />
              </Field>
              <Field label="重试间隔(毫秒)">
                <div className={cfg.retryCount === 0 ? 'pointer-events-none opacity-50' : ''}>
                  <NumberInput value={cfg.retryIntervalMs} min={0} max={3600000} step={1} onCommit={(n) => patch({ retryIntervalMs: Math.round(n) })} />
                </div>
              </Field>
              <Field label="失败时动作" hint="模型不可用/超时时的兜底">
                <Select
                  value={cfg.failAction}
                  onChange={(v) => patch({ failAction: v as JudgeConfigView['failAction'] })}
                  options={[
                    { value: 'allow', label: '放行' },
                    { value: 'ask', label: '转人工' },
                    { value: 'deny', label: '拒绝' },
                  ]}
                />
              </Field>
              <Field label="不完整快照处理">
                <Select
                  value={cfg.incompleteScriptAction}
                  onChange={(v) => patch({ incompleteScriptAction: v as JudgeConfigView['incompleteScriptAction'] })}
                  options={[
                    { value: 'ask', label: '转人工' },
                    { value: 'model', label: '交模型判定' },
                  ]}
                />
              </Field>
            </div>

            <div className="space-y-4 border-t border-slate-200 pt-4 dark:border-slate-800">
              <p className="text-[10px] font-semibold uppercase tracking-wider text-slate-400 dark:text-slate-500">待审批超时</p>
              <Field label="等待人工(秒)" hint="ask 落入待审批后的等待窗口">
                <NumberInput value={cfg.askTimeoutSeconds} min={5} onCommit={(n) => patch({ askTimeoutSeconds: Math.round(n) })} />
              </Field>
              <Field label="超时后">
                <Select
                  value={cfg.askTimeoutAction}
                  onChange={(v) => patch({ askTimeoutAction: v as JudgeConfigView['askTimeoutAction'] })}
                  options={[
                    { value: 'deny', label: '拒绝' },
                    { value: 'allow', label: '放行' },
                  ]}
                />
              </Field>
            </div>
          </div>
        </div>
      )}

      <div className="flex justify-end">
        <button
          type="button"
          onClick={handleSave}
          disabled={judgeSaving || judgeLoading}
          className="rounded-md bg-emerald-600 px-3 py-1.5 text-sm text-white hover:bg-emerald-500 disabled:opacity-50"
        >
          {judgeSaving ? '保存中…' : '保存配置'}
        </button>
      </div>
    </div>
  );
}
