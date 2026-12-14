import { useEffect, useState } from 'react';
import { ListOrdered, Play, Plus, Trash2, Zap } from 'lucide-react';
import ConfirmDialog from '@/components/common/ConfirmDialog';
import Select from '@/components/common/Select';
import Switch from '@/components/common/Switch';
import SettingsCard, { NumberField, SwitchRow } from './SettingsCard';
import { useSystemSettingsStore } from '@/stores/useSystemSettingsStore';
import { useToastStore } from '@/stores/useToastStore';
import type { ProxyPoolEntry } from '@/lib/types';
import type { SystemSettings } from '@/lib/types';

// 代理池卡:批量导入(POST /api/settings/proxy-pool/import,响应回 errors)/
// 条目启停与删除(PUT/DELETE /api/settings/proxy-pool/{id})/ 激活(POST …/{id}/activate)/
// 单条与全量测试(POST …/{id}/test、POST …/test-all,时延与出口 IP 回填列表)/
// 轮换与健康配置(proxy_rotate_* / proxy_health_*,存于大 settings JSON,经 save() 提交)。
const HEALTH_TONE: Record<string, string> = {
  healthy: 'bg-emerald-100 text-emerald-700 dark:bg-emerald-500/15 dark:text-emerald-400',
  'unhealthy-cooling': 'bg-amber-100 text-amber-700 dark:bg-amber-500/15 dark:text-amber-400',
  disabled: 'bg-slate-100 text-slate-500 dark:bg-slate-500/15 dark:text-slate-400',
};

function healthTone(health: string): string {
  return HEALTH_TONE[health] ?? 'bg-red-100 text-red-700 dark:bg-red-500/15 dark:text-red-400';
}

export default function ProxyPoolCard() {
  const push = useToastStore((s) => s.push);
  const saving = useSystemSettingsStore((s) => s.saving);
  const settings = useSystemSettingsStore((s) => s.settings);
  const setEgressDirect = useSystemSettingsStore((s) => s.setEgressDirect);
  const pool = useSystemSettingsStore((s) => s.pool);
  const poolLoading = useSystemSettingsStore((s) => s.poolLoading);
  const poolSaving = useSystemSettingsStore((s) => s.poolSaving);
  const importErrors = useSystemSettingsStore((s) => s.importErrors);
  const save = useSystemSettingsStore((s) => s.save);
  const loadPool = useSystemSettingsStore((s) => s.loadPool);
  const importPool = useSystemSettingsStore((s) => s.importPool);
  const updatePoolEntry = useSystemSettingsStore((s) => s.updatePoolEntry);
  const deletePoolEntry = useSystemSettingsStore((s) => s.deletePoolEntry);
  const testPoolEntry = useSystemSettingsStore((s) => s.testPoolEntry);
  const testAllPool = useSystemSettingsStore((s) => s.testAllPool);
  const activatePoolEntry = useSystemSettingsStore((s) => s.activatePoolEntry);

  const [importText, setImportText] = useState('');
  const [timedEnabled, setTimedEnabled] = useState(false);
  const [interval, setIntervalStr] = useState('300');
  const [onFailure, setOnFailure] = useState(true);
  const [strategy, setStrategy] = useState('sequential');
  const [threshold, setThreshold] = useState('3');
  const [cooldown, setCooldown] = useState('60');
  const [healthCheckInterval, setHealthCheckInterval] = useState('30');
  const [pendingDelete, setPendingDelete] = useState<ProxyPoolEntry | null>(null);
  const [testingId, setTestingId] = useState<string | null>(null);
  const [probeUrl, setProbeUrl] = useState('');
  const [reconnectMax, setReconnectMax] = useState('3');
  const [reconnectInterval, setReconnectInterval] = useState('30');
  const [directBusy, setDirectBusy] = useState(false);

  useEffect(() => {
    if (pool) {
      setTimedEnabled(pool.timedEnabled);
      setIntervalStr(String(pool.intervalSeconds));
      setOnFailure(pool.onFailure);
      setStrategy(pool.strategy);
      setThreshold(String(pool.healthFailThreshold));
      setCooldown(String(pool.healthCooldownSeconds));
      setHealthCheckInterval(String(pool.healthCheckIntervalSeconds));
    }
  }, [pool]);

  useEffect(() => {
    void loadPool();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    setProbeUrl(settings?.egressProbeUrl ?? '');
    setReconnectMax(String(settings?.proxyReconnectMaxAttempts ?? 3));
    setReconnectInterval(String(settings?.proxyReconnectIntervalSeconds ?? 30));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [settings?.egressProbeUrl, settings?.proxyReconnectMaxAttempts, settings?.proxyReconnectIntervalSeconds]);

  const handleDirect = () => {
    if (!window.confirm('切到直连会暴露真实出口 IP，仅建议在代理全部不可用时临时使用。继续？')) return;
    setDirectBusy(true);
    setEgressDirect()
      .then(() => push('已切到直连；恢复代理请在列表里重新激活任一成员', 'success'))
      .catch(() => push(useSystemSettingsStore.getState().error || '切换直连失败', 'error'))
      .finally(() => setDirectBusy(false));
  };

  const handleSaveReconnect = () => {
    const max = Number(reconnectMax);
    const interval = Number(reconnectInterval);
    if (!Number.isInteger(max) || max <= 0 || !Number.isInteger(interval) || interval <= 0) {
      push('重连次数与间隔必须为正整数', 'error');
      return;
    }
    save({ proxyReconnectMaxAttempts: max, proxyReconnectIntervalSeconds: interval })
      .then(() => push('重连策略已保存', 'success'))
      .catch(() => push(useSystemSettingsStore.getState().error || '保存失败', 'error'));
  };

  const handleImport = () => {
    if (importText.trim() === '') return;
    importPool(importText)
      .then(() => {
        const errs = useSystemSettingsStore.getState().importErrors;
        push(errs.length > 0 ? `导入完成,${errs.length} 行被跳过` : '导入完成', errs.length > 0 ? 'error' : 'success');
        setImportText('');
      })
      .catch(() => push(useSystemSettingsStore.getState().error || '导入失败', 'error'));
  };

  const handleTestEntry = (id: string) => {
    setTestingId(id);
    testPoolEntry(id)
      .then((r) => push(r.ok ? `连通,出口 ${r.exitIp || '—'}(${r.latencyMs}ms)` : r.error || '不通', r.ok ? 'success' : 'error'))
      .catch(() => push('测试失败', 'error'))
      .finally(() => setTestingId(null));
  };

  const handleTestAll = () => {
    testAllPool()
      .then(() => push('全量测试完成,时延已回填', 'success'))
      .catch(() => push(useSystemSettingsStore.getState().error || '全量测试失败', 'error'));
  };

  const saveRotate = (patch: Partial<SystemSettings>, okText: string) => {
    save(patch)
      .then(() => push(okText, 'success'))
      .catch(() => push(useSystemSettingsStore.getState().error || '保存失败', 'error'));
  };

  const handleSaveRotate = () => {
    const iv = Number(interval);
    if (!Number.isInteger(iv) || iv <= 0) {
      push('轮换间隔必须为正整数(秒)', 'error');
      return;
    }
    saveRotate(
      {
        proxyRotateTimedEnabled: timedEnabled,
        proxyRotateIntervalSeconds: iv,
        proxyRotateOnFailure: onFailure,
        proxyRotateStrategy: strategy === 'random' ? 'random' : 'sequential',
      },
      '轮换配置已保存',
    );
  };

  const handleSaveHealth = () => {
    const th = Number(threshold);
    const cd = Number(cooldown);
    const hi = Number(healthCheckInterval);
    if (![th, cd, hi].every((n) => Number.isInteger(n) && n > 0)) {
      push('健康配置必须为正整数', 'error');
      return;
    }
    saveRotate(
      {
        proxyHealthFailThreshold: th,
        proxyHealthCooldownSeconds: cd,
        proxyHealthCheckIntervalSeconds: hi,
      },
      '健康配置已保存',
    );
  };

  return (
    <SettingsCard
      title="出口代理"
      icon={ListOrdered}
      description="统一出口:代理池成员轮换/健康切换,或直连;所有目标流量、抓包上游与网络搜索都走这里。"
    >
      {/* 当前出口 + 直连 */}
      <div className="flex flex-wrap items-center gap-2 rounded-md border border-slate-200 bg-slate-50 px-3 py-2 text-sm dark:border-slate-800 dark:bg-slate-900/40">
        <span className="text-slate-500 dark:text-slate-400">当前出口:</span>
        <span className="font-medium">
          {pool ? (pool.entries.find((e) => e.id === pool.activeId)?.name || pool.entries.find((e) => e.id === pool.activeId)?.url || '直连') : '加载中…'}
        </span>
        {pool?.activeId ? (
          <button
            type="button"
            className="rounded border border-amber-300 px-2 py-0.5 text-xs text-amber-700 hover:bg-amber-100 disabled:opacity-50 dark:border-amber-800 dark:text-amber-300 dark:hover:bg-amber-950/40"
            disabled={directBusy || poolSaving}
            onClick={handleDirect}
            title="代理全部不可用时临时直连;会暴露真实出口 IP"
          >
            {directBusy ? '切换中…' : '切到直连'}
          </button>
        ) : (
          <span className="text-xs text-amber-600 dark:text-amber-400">直连中(真实出口 IP)</span>
        )}
        <span className="ml-auto text-xs text-slate-400 dark:text-slate-500">抓包只负责录制;出网统一走这里</span>
      </div>

      {/* 导入 */}
      <div className="grid gap-2">
        <label className="text-xs text-slate-500 dark:text-slate-400">
          批量导入:每行一条 <code className="font-mono">协议://user:pass@host:port|名称|备注</code>,# 开头为注释
        </label>
        <textarea
          className="input min-h-20 font-mono text-xs"
          placeholder={'http://user:pass@1.2.3.4:8080|机房A|低延迟\nsocks5://5.6.7.8:1080'}
          value={importText}
          onChange={(e) => setImportText(e.target.value)}
        />
        <div className="flex items-center gap-2">
          <button
            type="button"
            className="flex items-center gap-1 rounded-md bg-emerald-600 px-3 py-1.5 text-sm text-white hover:bg-emerald-500 disabled:cursor-not-allowed disabled:opacity-50"
            disabled={poolSaving || importText.trim() === ''}
            onClick={handleImport}
          >
            <Plus className="size-3.5" /> 导入
          </button>
          <button
            type="button"
            className="flex items-center gap-1 rounded-md border border-slate-300 px-3 py-1.5 text-sm text-slate-600 hover:bg-slate-100 disabled:cursor-not-allowed disabled:opacity-50 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800"
            disabled={poolSaving || !pool || pool.entries.length === 0}
            onClick={handleTestAll}
          >
            <Play className="size-3.5" /> {poolSaving ? '测试中…' : '全量测试'}
          </button>
        </div>
        {importErrors.length > 0 && (
          <div className="rounded-md border border-amber-300 bg-amber-50 p-2 text-xs text-amber-700 dark:border-amber-500/40 dark:bg-amber-500/10 dark:text-amber-400">
            {importErrors.map((e, i) => (
              <p key={i}>{e.line > 0 ? `第 ${e.line} 行` : ''} {e.input}: {e.error}</p>
            ))}
          </div>
        )}
      </div>

      {/* 条目列表 */}
      {poolLoading ? (
        <p className="py-4 text-center text-sm text-slate-500 dark:text-slate-400">加载代理池…</p>
      ) : !pool || pool.entries.length === 0 ? (
        <p className="py-4 text-center text-sm text-slate-500 dark:text-slate-400">代理池为空 —— 导入上游粘贴的代理后开始轮换。</p>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead>
              <tr className="border-b border-slate-200 text-slate-400 dark:border-slate-800 dark:text-slate-500">
                <th className="py-1.5 pr-2 font-normal">地址</th>
                <th className="py-1.5 pr-2 font-normal">健康</th>
                <th className="py-1.5 pr-2 font-normal">时延</th>
                <th className="py-1.5 pr-2 font-normal">出口 IP</th>
                <th className="py-1.5 pr-2 font-normal">启用</th>
                <th className="py-1.5 pr-2 font-normal"></th>
              </tr>
            </thead>
            <tbody>
              {pool.entries.map((e) => (
                <tr key={e.id} className="border-b border-slate-100 last:border-0 dark:border-slate-800/60">
                  <td className="max-w-56 py-1.5 pr-2">
                    <span className="flex items-center gap-1.5">
                      {pool.activeId === e.id && <Zap className="size-3 shrink-0 text-emerald-500" aria-label="当前激活" />}
                      <span className="truncate font-mono text-slate-700 dark:text-slate-200" title={e.url}>{e.url}</span>
                    </span>
                    {(e.name || e.remark) && <span className="block truncate text-slate-400 dark:text-slate-500">{[e.name, e.remark].filter(Boolean).join(' · ')}</span>}
                  </td>
                  <td className="py-1.5 pr-2">
                    <span className={`rounded px-1.5 py-0.5 text-[10px] ${healthTone(e.health)}`}>{e.health || '未知'}</span>
                    {e.consecutiveFailures > 0 && <span className="ml-1 text-red-500 dark:text-red-400" title="连续失败次数">×{e.consecutiveFailures}</span>}
                  </td>
                  <td className="py-1.5 pr-2 tabular-nums text-slate-600 dark:text-slate-300">{e.latencyMs ? `${e.latencyMs}ms` : '—'}</td>
                  <td className="py-1.5 pr-2 font-mono text-slate-600 dark:text-slate-300" title={e.lastError || e.egressIp}>{e.egressIp || '—'}</td>
                  <td className="py-1.5 pr-2">
                    <Switch checked={e.enabled} disabled={poolSaving} onChange={(v) => updatePoolEntry(e.id, { enabled: v }).catch(() => push('启停失败', 'error'))} />
                  </td>
                  <td className="py-1.5 pr-2">
                    <span className="flex items-center gap-1.5">
                      <button type="button" className="text-slate-500 hover:text-emerald-600 disabled:opacity-50 dark:text-slate-400 dark:hover:text-emerald-400" disabled={testingId === e.id} onClick={() => handleTestEntry(e.id)}>
                        {testingId === e.id ? '测试中' : '测试'}
                      </button>
                      {pool.activeId !== e.id && (
                        <button type="button" className="text-slate-500 hover:text-emerald-600 disabled:opacity-50 dark:text-slate-400 dark:hover:text-emerald-400" disabled={poolSaving || !e.enabled} onClick={() => activatePoolEntry(e.id).then(() => push('已激活', 'success')).catch(() => push('激活失败', 'error'))}>
                          激活
                        </button>
                      )}
                      <button type="button" className="text-slate-400 hover:text-red-500 dark:text-slate-500 dark:hover:text-red-400" onClick={() => setPendingDelete(e)} aria-label={`删除 ${e.url}`}>
                        <Trash2 className="size-3.5" />
                      </button>
                    </span>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {/* 轮换配置 */}
      <div className="border-t border-slate-100 pt-3 dark:border-slate-800">
        <SwitchRow
          label={timedEnabled ? '定时轮换:已开启' : '定时轮换:已关闭'}
          hint="按间隔在启用成员间轮换出口"
          checked={timedEnabled}
          disabled={saving}
          onChange={setTimedEnabled}
        />
        <div className="mt-2 grid grid-cols-2 items-end gap-2">
          <NumberField label="轮换间隔(秒)" value={interval} min={1} disabled={saving} onChange={setIntervalStr} />
          <div className="grid gap-1.5">
            <label className="text-xs text-slate-500 dark:text-slate-400">轮换策略</label>
            <Select value={strategy} onChange={setStrategy} options={[{ value: 'sequential', label: '顺序' }, { value: 'random', label: '随机' }]} />
          </div>
        </div>
        <div className="mt-2">
          <SwitchRow
            label="失败即轮换"
            hint="成员连续失败达到阈值后立刻切到下一个健康成员"
            checked={onFailure}
            disabled={saving}
            onChange={setOnFailure}
          />
        </div>
        <button
          type="button"
          className="mt-2 rounded-md border border-slate-300 px-3 py-1.5 text-sm text-slate-600 hover:bg-slate-100 disabled:opacity-50 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800"
          disabled={saving}
          onClick={handleSaveRotate}
        >
          保存轮换配置
        </button>
      </div>

      {/* 健康配置 */}
      <div className="border-t border-slate-100 pt-3 dark:border-slate-800">
        <div className="grid grid-cols-3 items-end gap-2">
          <NumberField label="失败阈值(次)" value={threshold} min={1} disabled={saving} onChange={setThreshold} />
          <NumberField label="冷却(秒)" value={cooldown} min={1} disabled={saving} onChange={setCooldown} />
          <NumberField label="健康检查间隔(秒)" value={healthCheckInterval} min={1} disabled={saving} onChange={setHealthCheckInterval} />
        </div>
        <button
          type="button"
          className="mt-2 rounded-md border border-slate-300 px-3 py-1.5 text-sm text-slate-600 hover:bg-slate-100 disabled:opacity-50 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800"
          disabled={saving}
          onClick={handleSaveHealth}
        >
          保存健康配置
        </button>
      </div>

      {/* 出口显示与重连 */}
      <div className="border-t border-slate-100 pt-3 dark:border-slate-800">
        <SwitchRow
          label="在页面顶部展示出口 IP"
          hint="开启后系统设置页顶部显示当前出口(直连/代理)IP与链路"
          checked={!!settings?.showEgressIp}
          disabled={saving}
          onChange={(v) => save({ showEgressIp: v })
            .then(() => push(v ? '已开启出口 IP 展示' : '已关闭出口 IP 展示', 'success'))
            .catch(() => push(useSystemSettingsStore.getState().error || '保存失败', 'error'))}
        />
        <div className="mt-2 flex items-end gap-2">
          <div className="min-w-0 flex-1">
            <label className="text-xs text-slate-500 dark:text-slate-400">自定义探测地址(留空 = 默认公共回显服务;内网环境可指向内网回显端点)</label>
            <input className="input font-mono" placeholder="https://ip.example.com" value={probeUrl} disabled={saving} onChange={(e) => setProbeUrl(e.target.value)} />
          </div>
          <button
            type="button"
            className="shrink-0 rounded-md border border-slate-300 px-3 py-2 text-sm text-slate-600 hover:bg-slate-100 disabled:opacity-50 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800"
            disabled={saving}
            onClick={() => save({ egressProbeUrl: probeUrl.trim() })
              .then(() => push('探测地址已保存', 'success'))
              .catch(() => push(useSystemSettingsStore.getState().error || '保存失败', 'error'))}
          >
            保存
          </button>
        </div>
        <details className="mt-2 text-xs">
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
      </div>

      {/* 切换记录 */}
      {pool && pool.switchLog.length > 0 && (
        <details className="text-xs">
          <summary className="cursor-pointer select-none text-slate-500 dark:text-slate-400">最近切换记录({pool.switchLog.length})</summary>
          <ul className="mt-2 flex flex-col gap-1">
            {pool.switchLog.slice(0, 8).map((l, i) => (
              <li key={i} className="flex flex-wrap gap-1.5 text-slate-500 dark:text-slate-400">
                <span className="tabular-nums">{l.at.replace('T', ' ').slice(0, 19)}</span>
                <span className="font-mono">{l.from || '直连'} → {l.to || '直连'}</span>
                <span className="text-slate-400 dark:text-slate-500">({l.reason})</span>
              </li>
            ))}
          </ul>
        </details>
      )}

      <ConfirmDialog
        open={pendingDelete != null}
        title="删除代理"
        message={`确认删除 ${pendingDelete?.url ?? ''}?若它是当前激活出口,流量会自动切到其它健康成员。`}
        danger
        onConfirm={() => {
          const entry = pendingDelete;
          setPendingDelete(null);
          if (!entry) return;
          deletePoolEntry(entry.id)
            .then(() => push(`已删除:${entry.url}`, 'success'))
            .catch(() => push(useSystemSettingsStore.getState().error || '删除失败', 'error'));
        }}
        onCancel={() => setPendingDelete(null)}
      />
    </SettingsCard>
  );
}
