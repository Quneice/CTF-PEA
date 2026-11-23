import { useState } from 'react';
import { useLlmSettingsStore, type LlmProfile, type SaveProfileInput } from '@/stores/useLlmSettingsStore';

const FORMATS = [
  { value: 'openai', label: 'OpenAI 兼容(Chat Completions)' },
  { value: 'openai-responses', label: 'OpenAI Responses' },
  { value: 'anthropic', label: 'Anthropic' },
];

// profile 新建/编辑表单。编辑时 api_key 留空 = 保留已存 key(占位显示尾缀提示)。
export default function ProfileForm({
  editing,
  onDone,
}: {
  editing: LlmProfile | null;
  onDone: () => void;
}) {
  const save = useLlmSettingsStore((s) => s.save);
  const test = useLlmSettingsStore((s) => s.test);
  const storeError = useLlmSettingsStore((s) => s.error);
  const [name, setName] = useState(editing?.name ?? '');
  const [format, setFormat] = useState(editing?.format ?? 'openai');
  const [baseUrl, setBaseUrl] = useState(editing?.baseUrl ?? '');
  const [model, setModel] = useState(editing?.model ?? '');
  const [apiKey, setApiKey] = useState('');
  const [streaming, setStreaming] = useState(editing?.streaming ?? true);
  // 轮询链成员字段(Task 24):优先级越大越先用(激活配置恒在链首);排除 = 不作故障转移目标
  const [priority, setPriority] = useState(editing ? String(editing.priority ?? 0) : '0');
  const [poolExclude, setPoolExclude] = useState(editing?.poolExclude ?? false);
  const [testResult, setTestResult] = useState<string | null>(null);

  const priorityNum = Number(priority);
  const input: SaveProfileInput = {
    id: editing?.id,
    name,
    format,
    model,
    baseUrl,
    apiKey,
    hasStoredKey: !!editing?.apiKeyHint,
    streaming,
    priority: Number.isFinite(priorityNum) ? Math.trunc(priorityNum) : 0,
    poolExclude,
  };

  const onSubmit = async () => {
    if (await save(input)) onDone();
  };

  const onTest = async () => {
    setTestResult(null);
    const ok = await test(input);
    setTestResult(ok ? '连通成功' : null);
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4">
      <div className="w-full max-w-lg space-y-4 rounded-xl border border-slate-200 bg-white p-6 dark:border-slate-800 dark:bg-slate-900">
        <h2 className="text-base font-semibold">{editing ? '编辑 LLM 配置' : '新建 LLM 配置'}</h2>
        <div className="grid grid-cols-2 gap-3">
          <div className="space-y-1">
            <label className="text-sm text-slate-600 dark:text-slate-300">配置名称</label>
            <input className="input" value={name} onChange={(e) => setName(e.target.value)} />
          </div>
          <div className="space-y-1">
            <label className="text-sm text-slate-600 dark:text-slate-300">接口格式</label>
            <select className="input" value={format} onChange={(e) => setFormat(e.target.value)}>
              {FORMATS.map((f) => (
                <option key={f.value} value={f.value}>
                  {f.label}
                </option>
              ))}
            </select>
          </div>
          <div className="col-span-2 space-y-1">
            <label className="text-sm text-slate-600 dark:text-slate-300">Base URL(留空用格式默认)</label>
            <input
              className="input"
              value={baseUrl}
              onChange={(e) => setBaseUrl(e.target.value)}
              placeholder="https://api.openai.com/v1"
            />
          </div>
          <div className="space-y-1">
            <label className="text-sm text-slate-600 dark:text-slate-300">模型</label>
            <input className="input" value={model} onChange={(e) => setModel(e.target.value)} placeholder="gpt-4o / claude-…" />
          </div>
          <div className="space-y-1">
            <label className="text-sm text-slate-600 dark:text-slate-300">API Key</label>
            <input
              className="input"
              type="password"
              value={apiKey}
              onChange={(e) => setApiKey(e.target.value)}
              placeholder={editing?.apiKeyHint ? `已保存(${editing.apiKeyHint}),留空保留` : 'sk-…'}
            />
          </div>
          <label className="col-span-2 flex items-center gap-2 text-sm text-slate-600 dark:text-slate-300">
            <input
              type="checkbox"
              checked={streaming}
              onChange={(e) => setStreaming(e.target.checked)}
              className="accent-emerald-600"
            />
            流式输出(SSE;网关不支持流式时关闭)
          </label>
          <div className="space-y-1">
            <label className="text-xs text-slate-500 dark:text-slate-400">轮询优先级(越大越先用)</label>
            <input
              className="input"
              type="number"
              value={priority}
              onChange={(e) => setPriority(e.target.value)}
            />
          </div>
          <label className="flex items-center gap-2 self-end text-sm text-slate-600 dark:text-slate-300">
            <input
              type="checkbox"
              checked={poolExclude}
              onChange={(e) => setPoolExclude(e.target.checked)}
              className="accent-emerald-600"
            />
            排除轮询(不作故障转移目标)
          </label>
        </div>

        {storeError && <p className="text-sm text-red-500">{storeError}</p>}
        {testResult && <p className="text-sm text-emerald-600 dark:text-emerald-400">{testResult}</p>}

        <div className="flex justify-between">
          <button type="button" onClick={() => void onTest()} className="rounded-md border border-slate-300 px-4 py-2 text-sm text-slate-600 hover:bg-slate-100 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800">
            测试连通
          </button>
          <div className="flex gap-2">
            <button type="button" onClick={onDone} className="rounded-md px-4 py-2 text-sm text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800">
              取消
            </button>
            <button type="button" onClick={() => void onSubmit()} className="rounded-md bg-emerald-600 px-4 py-2 text-sm text-white hover:bg-emerald-500">
              保存
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
