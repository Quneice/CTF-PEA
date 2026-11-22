import { useCallback, useEffect } from 'react';
import { Globe2, RefreshCw, X } from 'lucide-react';
import { useSystemSettingsStore } from '@/stores/useSystemSettingsStore';
import { useToastStore } from '@/stores/useToastStore';

// 出口 IP 横幅(上游 egress-ip-banner 语义,语义对照不抄代码):
// - settings.show_egress_ip 开启时展示;探测走 POST /api/settings/proxy/test
//   (仅展示,不带 resume —— 只有没有语义的设置页测试才允许释放被代理暂停的任务)
// - IP 从报告 checks[key=direct|global].result.exit_ip 取(egress_probe.go egressReport)
// - global_proxy 以已保存值为准(先回读 settings 再探测),10s 轮询 + 手动刷新 + 关闭
const POLL_MS = 10000;

export default function EgressIpBanner() {
  const push = useToastStore((s) => s.push);
  const enabled = useSystemSettingsStore((s) => !!s.settings?.showEgressIp);
  const report = useSystemSettingsStore((s) => s.egressReport);
  const testing = useSystemSettingsStore((s) => s.egressTesting);
  const save = useSystemSettingsStore((s) => s.save);

  // 每次探测前先回读已保存的 global_proxy —— 设置页刚保存的代理必须立即生效
  const probeFromSaved = useCallback(async () => {
    try {
      await useSystemSettingsStore.getState().load();
      const proxy = useSystemSettingsStore.getState().settings?.globalProxy ?? '';
      await useSystemSettingsStore.getState().testEgress(proxy);
    } catch {
      /* 探测失败不打断页面;横幅会显示失败态 */
    }
  }, []);

  useEffect(() => {
    if (!enabled) return;
    void probeFromSaved();
    const timer = window.setInterval(() => void probeFromSaved(), POLL_MS);
    return () => window.clearInterval(timer);
  }, [enabled, probeFromSaved]);

  if (!enabled) return null;

  const direct = report?.checks.find((c) => c.key === 'direct');
  const global = report?.checks.find((c) => c.key === 'global');

  const ipText = (check: typeof direct) => {
    if (!check) return '未探测';
    if (check.skipped) return '未配置';
    if (!check.result.ok) return '探测失败';
    return check.result.exitIp || '已连通';
  };

  const handleDismiss = () => {
    save({ showEgressIp: false })
      .then(() => push('已隐藏出口 IP 展示', 'success'))
      .catch(() => push(useSystemSettingsStore.getState().error || '保存失败', 'error'));
  };

  return (
    <div className="flex flex-wrap items-center justify-center gap-3 rounded-xl border border-slate-200 bg-white px-4 py-2 text-xs dark:border-slate-800 dark:bg-slate-900" role="status" aria-live="polite">
      <Globe2 className="size-3.5 shrink-0 text-emerald-600 dark:text-emerald-400" />
      {testing && !report ? (
        <span className="text-slate-500 dark:text-slate-400">正在探测出口 IP…</span>
      ) : (
        <span className="flex flex-wrap items-center gap-3">
          <span className="min-w-0">
            <span className="text-slate-500 dark:text-slate-400">直连 IP</span>
            <span className="ml-1 font-mono text-slate-700 dark:text-slate-200" title={direct && !direct.result.ok ? direct.result.error : undefined}>
              {ipText(direct)}
            </span>
            {direct?.result.ok && direct.result.latencyMs > 0 && <span className="ml-1 text-slate-400 dark:text-slate-500">{direct.result.latencyMs}ms</span>}
          </span>
          <span className="min-w-0">
            <span className="text-slate-500 dark:text-slate-400">全局代理 IP</span>
            <span
              className={`ml-1 font-mono ${direct && global && !global.result.ok && !global.skipped ? 'text-red-600 dark:text-red-400' : 'text-slate-700 dark:text-slate-200'}`}
              title={global && !global.result.ok && !global.skipped ? global.result.error : global?.skipReason}
            >
              {ipText(global)}
            </span>
            {global?.result.ok && global.result.latencyMs > 0 && <span className="ml-1 text-slate-400 dark:text-slate-500">{global.result.latencyMs}ms</span>}
          </span>
        </span>
      )}
      <button
        type="button"
        className="rounded p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-600 disabled:cursor-not-allowed disabled:opacity-50 dark:hover:bg-slate-800 dark:hover:text-slate-200"
        disabled={testing}
        onClick={() => void probeFromSaved()}
        aria-label="刷新出口 IP"
      >
        <RefreshCw className={`size-3.5 ${testing ? 'animate-spin' : ''}`} />
      </button>
      <button
        type="button"
        className="rounded p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-600 dark:hover:bg-slate-800 dark:hover:text-slate-200"
        onClick={handleDismiss}
        aria-label="关闭出口 IP 展示"
      >
        <X className="size-3.5" />
      </button>
    </div>
  );
}
