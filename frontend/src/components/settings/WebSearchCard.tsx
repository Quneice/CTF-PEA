import { useEffect, useState } from 'react';
import { Globe } from 'lucide-react';
import SettingsCard, { SwitchRow } from './SettingsCard';
import Select from '@/components/common/Select';
import { useSystemSettingsStore } from '@/stores/useSystemSettingsStore';
import { useToastStore } from '@/stores/useToastStore';
import type { SystemSettings } from '@/lib/types';

// 网络搜索卡:web_search_enabled / web_search_backend / 各后端 API key(只写:
// 留空提交不改动已存 key,需要清除时用「清除」)/ web_search_proxy(搜索独立出口代理)。
// 测试:POST /api/settings/web-search/test(地址取表单值,key 留空回落已存值)。
const BACKENDS = [
  { value: 'ddgs', label: 'DuckDuckGo(免费)' },
  { value: 'brave-free', label: 'Brave(免费额度)' },
  { value: 'tavily', label: 'Tavily(需 API Key)' },
  { value: 'deepseek', label: 'DeepSeek(需 API Key)' },
];

const KEY_PLACEHOLDER = '已配置 —— 留空保持不变';

export default function WebSearchCard() {
  const push = useToastStore((s) => s.push);
  const settings = useSystemSettingsStore((s) => s.settings);
  const saving = useSystemSettingsStore((s) => s.saving);
  const webSearchTest = useSystemSettingsStore((s) => s.webSearchTest);
  const webSearchTesting = useSystemSettingsStore((s) => s.webSearchTesting);
  const save = useSystemSettingsStore((s) => s.save);
  const testWebSearch = useSystemSettingsStore((s) => s.testWebSearch);

  const [backend, setBackend] = useState('ddgs');
  const [braveKey, setBraveKey] = useState('');
  const [tavilyKey, setTavilyKey] = useState('');
  const [deepseekKey, setDeepseekKey] = useState('');
  const [searchProxy, setSearchProxy] = useState('');

  useEffect(() => {
    setBackend(settings?.webSearchBackend ?? 'ddgs');
    setSearchProxy(settings?.webSearchProxy ?? '');
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [settings?.webSearchBackend, settings?.webSearchProxy]);

  const savePatch = (patch: Partial<SystemSettings>, okText: string) => {
    save(patch)
      .then(() => push(okText, 'success'))
      .catch(() => push(useSystemSettingsStore.getState().error || '保存失败', 'error'));
  };

  const handleTest = () => {
    testWebSearch({
      backend,
      proxy: searchProxy.trim(),
      braveKey: backend === 'brave-free' && braveKey.trim() ? braveKey.trim() : undefined,
      tavilyKey: backend === 'tavily' && tavilyKey.trim() ? tavilyKey.trim() : undefined,
      deepseekKey: backend === 'deepseek' && deepseekKey.trim() ? deepseekKey.trim() : undefined,
    })
      .then(() => {
        const r = useSystemSettingsStore.getState().webSearchTest;
        if (r?.ok) push(`搜索连通(${r.count ?? 0} 条结果)`, 'success');
        else push(r?.error || '搜索测试失败', 'error');
      })
      .catch(() => push('搜索测试失败', 'error'));
  };

  return (
    <SettingsCard
      title="网络搜索"
      icon={Globe}
      description="为 agent 提供联网检索能力;可单独配一条搜索出口代理(留空 = 直连)。"
    >
      {settings && (
        <>
          <SwitchRow
            label={settings.webSearchEnabled ? '网络搜索:已开启' : '网络搜索:已关闭'}
            checked={settings.webSearchEnabled}
            disabled={saving}
            onChange={(v) => savePatch({ webSearchEnabled: v }, v ? '网络搜索已开启' : '网络搜索已关闭')}
          />
          {settings.webSearchEnabled && (
            <>
              <div className="flex items-center justify-between gap-4">
                <p className="text-sm text-slate-700 dark:text-slate-200">搜索后端</p>
                <Select
                  value={backend}
                  options={BACKENDS}
                  onChange={(v) => {
                    setBackend(v);
                    savePatch({ webSearchBackend: v }, '搜索后端已切换');
                  }}
                />
              </div>

              {backend === 'brave-free' && (
                <div className="rounded-md border border-slate-200 p-3 dark:border-slate-800">
                  <p className="mb-2 text-xs text-slate-500 dark:text-slate-400">
                    Brave Search API Key{settings.braveKeySet && <span className="ml-1 text-emerald-600 dark:text-emerald-400">已配置</span>}
                    (免费额度每月 2000 次)
                  </p>
                  <div className="flex gap-2">
                    <input className="input" type="password" autoComplete="off" placeholder={settings.braveKeySet ? KEY_PLACEHOLDER : '输入 Brave API Key'} value={braveKey} disabled={saving} onChange={(e) => setBraveKey(e.target.value)} />
                    <button type="button" className="shrink-0 rounded-md bg-emerald-600 px-3 py-2 text-sm text-white hover:bg-emerald-500 disabled:opacity-50" disabled={saving || braveKey.trim() === ''} onClick={() => { savePatch({ braveSearchApiKey: braveKey.trim() }, 'Brave Key 已保存'); setBraveKey(''); }}>保存</button>
                    {settings.braveKeySet && (
                      <button type="button" className="shrink-0 rounded-md border border-slate-300 px-3 py-2 text-sm text-slate-600 hover:bg-slate-100 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800" disabled={saving} onClick={() => savePatch({ braveSearchApiKey: '' }, 'Brave Key 已清除')}>清除</button>
                    )}
                  </div>
                </div>
              )}

              {backend === 'tavily' && (
                <div className="rounded-md border border-slate-200 p-3 dark:border-slate-800">
                  <p className="mb-2 text-xs text-slate-500 dark:text-slate-400">
                    Tavily API Key{settings.tavilyKeySet && <span className="ml-1 text-emerald-600 dark:text-emerald-400">已配置</span>}
                  </p>
                  <div className="flex gap-2">
                    <input className="input" type="password" autoComplete="off" placeholder={settings.tavilyKeySet ? KEY_PLACEHOLDER : '输入 Tavily API Key'} value={tavilyKey} disabled={saving} onChange={(e) => setTavilyKey(e.target.value)} />
                    <button type="button" className="shrink-0 rounded-md bg-emerald-600 px-3 py-2 text-sm text-white hover:bg-emerald-500 disabled:opacity-50" disabled={saving || tavilyKey.trim() === ''} onClick={() => { savePatch({ tavilySearchApiKey: tavilyKey.trim() }, 'Tavily Key 已保存'); setTavilyKey(''); }}>保存</button>
                    {settings.tavilyKeySet && (
                      <button type="button" className="shrink-0 rounded-md border border-slate-300 px-3 py-2 text-sm text-slate-600 hover:bg-slate-100 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800" disabled={saving} onClick={() => savePatch({ tavilySearchApiKey: '' }, 'Tavily Key 已清除')}>清除</button>
                    )}
                  </div>
                </div>
              )}

              {backend === 'deepseek' && (
                <div className="rounded-md border border-slate-200 p-3 dark:border-slate-800">
                  <p className="mb-2 text-xs text-slate-500 dark:text-slate-400">
                    DeepSeek Search API Key{settings.deepseekSearchKeySet && <span className="ml-1 text-emerald-600 dark:text-emerald-400">已配置</span>}
                    (走 DeepSeek 的联网搜索接口,需自备网络出口)
                  </p>
                  <div className="flex gap-2">
                    <input className="input" type="password" autoComplete="off" placeholder={settings.deepseekSearchKeySet ? KEY_PLACEHOLDER : '输入 DeepSeek Search API Key'} value={deepseekKey} disabled={saving} onChange={(e) => setDeepseekKey(e.target.value)} />
                    <button type="button" className="shrink-0 rounded-md bg-emerald-600 px-3 py-2 text-sm text-white hover:bg-emerald-500 disabled:opacity-50" disabled={saving || deepseekKey.trim() === ''} onClick={() => { savePatch({ deepseekSearchApiKey: deepseekKey.trim() }, 'DeepSeek Key 已保存'); setDeepseekKey(''); }}>保存</button>
                    {settings.deepseekSearchKeySet && (
                      <button type="button" className="shrink-0 rounded-md border border-slate-300 px-3 py-2 text-sm text-slate-600 hover:bg-slate-100 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800" disabled={saving} onClick={() => savePatch({ deepseekSearchApiKey: '' }, 'DeepSeek Key 已清除')}>清除</button>
                    )}
                  </div>
                </div>
              )}

              <div className="flex items-end gap-2 border-t border-slate-100 pt-3 dark:border-slate-800">
                <div className="min-w-0 flex-1">
                  <label className="text-xs text-slate-500 dark:text-slate-400">搜索独立出口代理(http/https/socks5,留空 = 直连)</label>
                  <input className="input font-mono" placeholder="http://user:pass@host:port" value={searchProxy} disabled={saving} onChange={(e) => setSearchProxy(e.target.value)} />
                </div>
                <button type="button" className="shrink-0 rounded-md bg-emerald-600 px-3 py-2 text-sm text-white hover:bg-emerald-500 disabled:opacity-50" disabled={saving} onClick={() => savePatch({ webSearchProxy: searchProxy.trim() }, '搜索代理已保存')}>保存</button>
              </div>

              <div className="flex items-center gap-2">
                <button type="button" className="rounded-md border border-slate-300 px-3 py-1.5 text-sm text-slate-600 hover:bg-slate-100 disabled:cursor-not-allowed disabled:opacity-50 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800" disabled={webSearchTesting} onClick={handleTest}>
                  {webSearchTesting ? '测试中…' : '测试连通'}
                </button>
                {webSearchTest && (
                  <span className={`text-xs ${webSearchTest.ok ? 'text-emerald-600 dark:text-emerald-400' : 'text-red-600 dark:text-red-400'}`}>
                    {webSearchTest.ok ? `连通,返回 ${webSearchTest.count ?? 0} 条结果` : webSearchTest.error || '测试失败'}
                  </span>
                )}
              </div>
            </>
          )}
        </>
      )}
    </SettingsCard>
  );
}
