import { useEffect, useState } from 'react';
import { PlugZap } from 'lucide-react';
import { useLlmSettingsStore } from '@/stores/useLlmSettingsStore';

const FORMATS = [
  { value: 'openai', label: 'OpenAI 兼容(Chat Completions)' },
  { value: 'openai-responses', label: 'OpenAI Responses' },
  { value: 'anthropic', label: 'Anthropic' },
];

// 直连全局供应商配置卡(Task 24 吸收上游 GET/POST /api/llm + test + models):
// 引擎未配 profile 时也可用全局直连配置起步;保存成功回显服务端返回的生效配置。
// api_key 留空 = 保留已存 key(服务端 setLLM 语义);测试/拉模型也支持留空回退已存 key。
export default function DirectProviderCard() {
  const {
    direct,
    directError,
    directSaving,
    loadDirect,
    saveDirect,
    testDirect,
    fetchModels,
  } = useLlmSettingsStore();
  const [format, setFormat] = useState('openai');
  const [model, setModel] = useState('');
  const [baseUrl, setBaseUrl] = useState('');
  const [proxy, setProxy] = useState('');
  const [apiKey, setApiKey] = useState('');
  const [models, setModels] = useState<string[]>([]);
  const [modelsMsg, setModelsMsg] = useState<string | null>(null);
  const [testOk, setTestOk] = useState<string | null>(null);

  useEffect(() => {
    void loadDirect();
  }, [loadDirect]);

  // 加载完成后把生效配置回填表单(仅在用户未改动时覆盖一次)
  useEffect(() => {
    if (!direct) return;
    setFormat(direct.provider || 'openai');
    setModel((cur) => cur || direct.model);
    setBaseUrl((cur) => cur || direct.baseUrl);
    setProxy((cur) => cur || direct.proxy);
  }, [direct]);

  const input = {
    provider: format,
    model,
    baseUrl,
    proxy,
    apiKey,
    hasStoredKey: !!direct?.keySet,
  };

  const onTest = async () => {
    setTestOk(null);
    if (await testDirect(input)) setTestOk('连通成功');
  };

  const onModels = async () => {
    setModelsMsg(null);
    setModels([]);
    const r = await fetchModels(input);
    if (r.ok) {
      setModels(r.models);
      setModelsMsg(`拉取到 ${r.models.length} 个模型`);
    } else {
      setModelsMsg(r.error || '拉取失败');
    }
  };

  const onSave = async () => {
    if (await saveDirect(input)) {
      setApiKey('');
      setTestOk(null);
    }
  };

  return (
    <section className="rounded-xl border border-slate-200 bg-white p-4 dark:border-slate-800 dark:bg-slate-900">
      <div className="mb-3 flex items-start gap-2">
        <PlugZap className="mt-0.5 size-4 shrink-0 text-emerald-600 dark:text-emerald-400" />
        <div className="min-w-0 flex-1">
          <h2 className="text-sm font-semibold text-slate-800 dark:text-slate-100">直连供应商配置</h2>
          <p className="mt-0.5 text-xs text-slate-500 dark:text-slate-400">
            全局生效的供应商/模型(不经 profile)。api_key 留空 = 保留已存 key。
            {direct && (
              <span className="ml-1 text-slate-400 dark:text-slate-500">
                当前:{direct.configured ? '已配置' : '未配置'}
                {direct.configured && ` · ${direct.provider} / ${direct.model}`}
                {direct.configured && (direct.keySet ? ' · key 已设置' : ' · 未设 key')}
              </span>
            )}
          </p>
        </div>
      </div>

      <div className="grid grid-cols-2 gap-3">
        <div className="space-y-1">
          <label className="text-xs text-slate-500 dark:text-slate-400">接口格式</label>
          <select className="input" value={format} onChange={(e) => setFormat(e.target.value)}>
            {FORMATS.map((f) => (
              <option key={f.value} value={f.value}>
                {f.label}
              </option>
            ))}
          </select>
        </div>
        <div className="space-y-1">
          <label className="text-xs text-slate-500 dark:text-slate-400">模型</label>
          <input
            className="input"
            value={model}
            list="direct-model-options"
            onChange={(e) => setModel(e.target.value)}
            placeholder="gpt-4o / claude-…"
          />
          <datalist id="direct-model-options">
            {models.map((m) => (
              <option key={m} value={m} />
            ))}
          </datalist>
        </div>
        <div className="col-span-2 space-y-1">
          <label className="text-xs text-slate-500 dark:text-slate-400">Base URL(留空用格式默认)</label>
          <input
            className="input"
            value={baseUrl}
            onChange={(e) => setBaseUrl(e.target.value)}
            placeholder="https://api.openai.com/v1"
          />
        </div>
        <div className="space-y-1">
          <label className="text-xs text-slate-500 dark:text-slate-400">API Key{direct?.keySet && '(已保存,留空保留)'}</label>
          <input className="input" type="password" value={apiKey} onChange={(e) => setApiKey(e.target.value)} placeholder="sk-…" />
        </div>
        <div className="space-y-1">
          <label className="text-xs text-slate-500 dark:text-slate-400">出站代理(可选)</label>
          <input className="input" value={proxy} onChange={(e) => setProxy(e.target.value)} placeholder="http://127.0.0.1:8080" />
        </div>
      </div>

      {models.length > 0 && (
        <div className="flex flex-wrap gap-1 pt-1">
          {models.slice(0, 12).map((m) => (
            <button
              key={m}
              type="button"
              onClick={() => setModel(m)}
              className="rounded border border-slate-300 px-2 py-0.5 font-mono text-xs text-slate-600 hover:bg-slate-100 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800"
            >
              {m}
            </button>
          ))}
        </div>
      )}

      {(directError || testOk || modelsMsg) && (
        <div className="space-y-0.5 text-xs">
          {directError && <p className="text-red-500">{directError}</p>}
          {testOk && <p className="text-emerald-600 dark:text-emerald-400">{testOk}</p>}
          {modelsMsg && <p className="text-slate-500 dark:text-slate-400">{modelsMsg}</p>}
        </div>
      )}

      <div className="flex flex-wrap gap-2">
        <button
          type="button"
          onClick={() => void onTest()}
          className="rounded-md border border-slate-300 px-3 py-1.5 text-xs text-slate-600 hover:bg-slate-100 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800"
        >
          测试连通
        </button>
        <button
          type="button"
          onClick={() => void onModels()}
          className="rounded-md border border-slate-300 px-3 py-1.5 text-xs text-slate-600 hover:bg-slate-100 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800"
        >
          拉取模型列表
        </button>
        <button
          type="button"
          disabled={directSaving}
          onClick={() => void onSave()}
          className="rounded-md bg-emerald-600 px-3 py-1.5 text-xs text-white hover:bg-emerald-500 disabled:opacity-50"
        >
          {directSaving ? '保存中…' : '保存直连配置'}
        </button>
      </div>
    </section>
  );
}
