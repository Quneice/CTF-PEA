import { useEffect, useState } from 'react';
import { Network } from 'lucide-react';
import SettingsCard, { NumberField, SwitchRow } from './SettingsCard';
import { useSystemSettingsStore } from '@/stores/useSystemSettingsStore';
import { useToastStore } from '@/stores/useToastStore';
import type { SystemSettings } from '@/lib/types';
import type { EgressCheck } from '@/stores/systemSettings/systemSettingsDomain';

// 出口代理卡:global_proxy(全局出口代理,空 = 直连)+ 连通测试(POST /api/settings/proxy/test,
// 报告含 ① 直连 IP / ② 经全局代理出口 IP 与时延)+ show_egress_ip(顶栏横幅开关)+
// egress_probe_url(自定义探测地址)+ 断线重连策略(proxy_reconnect_*)。
// 注意:server 没有独立 GET/PUT /api/settings/proxy 路由 —— 这些键都在大 JSON 里,经 save() 提交。
function CheckLine({ check }: { check: EgressCheck }) {
  const failed = !check.skipped && !check.result.ok;
  return (
    <div className="flex flex-wrap items-center gap-2 text-xs">
      <span className="text-slate-500 dark:text-slate-400">{check.label}</span>
      {check.skipped ? (
        <span className="text-slate-400 dark:text-slate-500" title={check.skipReason}>已跳过({check.skipReason || check.skipCode || '未配置'})</span>
      ) : (
        <>
          <span className={`font-mono ${failed ? 'text-red-600 dark:text-red-400' : 'text-emerald-600 dark:text-emerald-400'}`}>
            {check.result.ok ? check.result.exitIp || '已连通' : check.result.error || '探测失败'}
          </span>
          {check.result.ok && check.result.latencyMs > 0 && <span className="text-slate-400 dark:text-slate-500" title="探测时延">{check.result.latencyMs}ms</span>}
          {check.path && <span className="truncate font-mono text-slate-400 dark:text-slate-500" title="实际使用链路">via {check.path}</span>}
        </>
      )}
    </div>
  );
}

export default function ProxyCard() {
  const push = useToastStore((s) => s.push);
  const settings = useSystemSettingsStore((s) => s.settings);
  const saving = useSystemSettingsStore((s) => s.saving);
  const egressReport = useSystemSettingsStore((s) => s.egressReport);
  const egressTesting = useSystemSettingsStore((s) => s.egressTesting);
  const egressError = useSystemSettingsStore((s) => s.egressError);
  const save = useSystemSettingsStore((s) => s.save);
  const testEgress = useSystemSettingsStore((s) => s.testEgress);

  const [proxy, setProxy] = useState('');
  const [probeUrl, setProbeUrl] = useState('');
  const [reconnectMax, setReconnectMax] = useState('3');
  const [reconnectInterval, setReconnectInterval] = useState('30');

  useEffect(() => {
    setProxy(settings?.globalProxy ?? '');
    setProbeUrl(settings?.egressProbeUrl ?? '');
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [settings?.globalProxy, settings?.egressProbeUrl]);
  useEffect(() => {
    setReconnectMax(String(settings?.proxyReconnectMaxAttempts ?? 3));
    setReconnectInterval(String(settings?.proxyReconnectIntervalSeconds ?? 30));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [settings?.proxyReconnectMaxAttempts, settings?.proxyReconnectIntervalSeconds]);

  const savePatch = (patch: Partial<SystemSettings>, okText: string) => {
    save(patch)
      .then(() => push(okText, 'success'))
      .catch(() => push(useSystemSettingsStore.getState().error || '保存失败', 'error'));
  };

  const handleTest = () => {
    // 测表单里当前的值(未保存也能测);空 = 测直连
    testEgress(proxy.trim())
      .then((report) => push(report.ok ? '出口链路连通' : '出口链路探测未通过', report.ok ? 'success' : 'error'))
      .catch(() => push(useSystemSettingsStore.getState().egressError || '探测失败', 'error'));
  };

  const handleSaveReconnect = () => {
    const max = Number(reconnectMax);
    const interval = Number(reconnectInterval);
    if (!Number.isInteger(max) || max <= 0 || !Number.isInteger(interval) || interval <= 0) {
      push('重连次数与间隔必须为正整数', 'error');
      return;
    }
    savePatch({ proxyReconnectMaxAttempts: max, proxyReconnectIntervalSeconds: interval }, '重连策略已保存');
  };

  const global = egressReport?.checks.find((c) => c.key === 'global');

  return (
    <SettingsCard
      title="全局出口代理"
      icon={Network}
      description="所有目标流量经此代理出网(http/https/socks5);留空 = 直连。切换代理会让被代理故障暂停的任务尝试恢复。"
    >
      {settings && (
        <>
          <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
            <input
              className="input font-mono"
              placeholder="http://user:pass@host:port"
              autoComplete="off"
              value={proxy}
              disabled={saving}
              onChange={(e) => setProxy(e.target.value)}
            />
            <div className="flex shrink-0 gap-2">
              <button
                type="button"
                className="rounded-md bg-emerald-600 px-3 py-2 text-sm text-white hover:bg-emerald-500 disabled:cursor-not-allowed disabled:opacity-50"
                disabled={saving}
                onClick={() => savePatch({ globalProxy: proxy.trim() }, '出口代理已保存')}
              >
                保存
              </button>
              <button
                type="button"
                className="rounded-md border border-slate-300 px-3 py-2 text-sm text-slate-600 hover:bg-slate-100 disabled:cursor-not-allowed disabled:opacity-50 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800"
                disabled={egressTesting}
                onClick={handleTest}
              >
                {egressTesting ? '测试中…' : '测试'}
              </button>
            </div>
          </div>
          <p className="text-xs text-slate-500 dark:text-slate-400">
            {proxy.trim() ? '已填写代理地址;保存后对之后启动的任务生效。' : '未配置代理,目标流量直连出网。'}
          </p>

          {egressReport && (
            <div className="flex flex-col gap-1.5 rounded-md border border-slate-200 p-3 dark:border-slate-800">
              {egressReport.checks.map((c) => (
                <CheckLine key={c.key} check={c} />
              ))}
              {global?.result.ok && global.result.viaLabel && (
                <p className="text-xs text-slate-400 dark:text-slate-500">链路形态:{global.result.viaLabel}</p>
              )}
              {egressReport.warnings.map((w) => (
                <p key={w} className="text-xs text-amber-600 dark:text-amber-400">{w}</p>
              ))}
            </div>
          )}

          <div className="border-t border-slate-100 pt-3 dark:border-slate-800">
            <SwitchRow
              label="在页面顶部展示出口 IP"
              hint="开启后系统设置页顶部显示直连 / 全局代理出口 IP(每 10 秒刷新)"
              checked={!!settings.showEgressIp}
              disabled={saving}
              onChange={(v) => savePatch({ showEgressIp: v }, v ? '已开启出口 IP 展示' : '已关闭出口 IP 展示')}
            />
          </div>

          <div className="flex items-end gap-2">
            <div className="min-w-0 flex-1">
              <label className="text-xs text-slate-500 dark:text-slate-400">自定义探测地址(留空 = 默认公共回显服务;内网环境可指向内网回显端点)</label>
              <input className="input font-mono" placeholder="https://ip.example.com" value={probeUrl} disabled={saving} onChange={(e) => setProbeUrl(e.target.value)} />
            </div>
            <button
              type="button"
              className="shrink-0 rounded-md border border-slate-300 px-3 py-2 text-sm text-slate-600 hover:bg-slate-100 disabled:opacity-50 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800"
              disabled={saving}
              onClick={() => savePatch({ egressProbeUrl: probeUrl.trim() }, '探测地址已保存')}
            >
              保存
            </button>
          </div>

          <details className="text-xs">
            <summary className="cursor-pointer select-none text-slate-500 dark:text-slate-400">断线重连策略(代理故障自动暂停任务后的恢复行为)</summary>
            <div className="mt-2 flex flex-col gap-2 rounded-md border border-slate-200 p-3 dark:border-slate-800">
              <div className="grid grid-cols-2 gap-2">
                <NumberField label="重试次数上限" value={reconnectMax} min={1} disabled={saving} onChange={setReconnectMax} />
                <NumberField label="重试间隔(秒)" value={reconnectInterval} min={1} disabled={saving} onChange={setReconnectInterval} />
              </div>
              <button
                type="button"
                className="self-start rounded-md border border-slate-300 px-3 py-1.5 text-sm text-slate-600 hover:bg-slate-100 disabled:opacity-50 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800"
                disabled={saving}
                onClick={handleSaveReconnect}
              >
                保存策略
              </button>
            </div>
          </details>

          {egressError && <p className="text-xs text-red-600 dark:text-red-400">{egressError}</p>}
        </>
      )}
    </SettingsCard>
  );
}
