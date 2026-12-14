import { useEffect } from 'react';
import { Globe2, RefreshCw, X } from 'lucide-react';
import { useEgressIpStore } from '@/stores/useEgressIpStore';
import { useSystemSettingsStore } from '@/stores/useSystemSettingsStore';
import { useToastStore } from '@/stores/useToastStore';

// 顶栏出口 IP：显示“当前实际链路”的出口（捕获开经 MITM，关经全局代理/直连）。
// - show_egress_ip 开关（默认开）；关闭后不再轮询
// - 10s 轮询 + 页面隐藏暂停 + 点击立即刷新
// - 保存全局代理/切换捕获后（settings 变化）立即刷新，不等下一轮
const POLL_MS = 10000;

export default function EgressIpChip() {
  const push = useToastStore((s) => s.push);
  const settings = useSystemSettingsStore((s) => s.settings);
  const loadSettings = useSystemSettingsStore((s) => s.load);
  const save = useSystemSettingsStore((s) => s.save);
  const data = useEgressIpStore((s) => s.data);
  const loading = useEgressIpStore((s) => s.loading);
  const error = useEgressIpStore((s) => s.error);
  const refresh = useEgressIpStore((s) => s.refresh);
  const setDirect = useEgressIpStore((s) => s.setDirect);

  const enabled = !!settings?.showEgressIp;

  // 顶栏在所有页面挂载；设置还没加载时补一次，否则不知道开关状态。
  useEffect(() => {
    if (!settings) void loadSettings();
  }, [settings, loadSettings]);

  useEffect(() => {
    if (!enabled) return;
    const tick = () => {
      if (!document.hidden) void refresh();
    };
    tick();
    const timer = window.setInterval(tick, POLL_MS);
    const onVisible = () => {
      if (!document.hidden) void refresh();
    };
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', onVisible);
    };
    // settings.globalProxy / trafficCapture 变化 → 立即刷新（保存代理、切换捕获）
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [enabled, refresh, settings?.globalProxy, settings?.trafficCapture]);

  if (!enabled) return null;

  const failed = !!error || (data != null && !data.ok);
  const ipText = failed ? '探测失败' : data?.ip || (loading ? '探测中…' : '未知');
  const detail = failed
    ? error || data?.error || '出口探测失败'
    : data
      ? [data.routeLabel, data.latencyMs > 0 ? `${data.latencyMs}ms` : '', data.via ? `via ${data.via}` : '']
          .filter(Boolean)
          .join(' · ')
      : '正在探测当前出口 IP';

  const handleDirect = () => {
    if (!window.confirm('切到直连会暴露真实出口 IP，仅建议在代理不可用时临时使用。继续？')) return;
    setDirect()
      .then(() => push('已切到直连（真实 IP 可能暴露）；恢复代理请在 设置 → 代理池 重新激活', 'info'))
      .catch(() => push(useEgressIpStore.getState().error || '切换直连失败', 'error'));
  };

  const handleHide = () => {
    save({ showEgressIp: false })
      .then(() => push('已关闭出口 IP 展示', 'success'))
      .catch(() => push(useSystemSettingsStore.getState().error || '保存失败', 'error'));
  };

  return (
    <div
      className={`flex items-center gap-1.5 rounded-md border px-2 py-1 text-xs ${
        failed
          ? 'border-red-200 bg-red-50 text-red-700 dark:border-red-900 dark:bg-red-950/40 dark:text-red-300'
          : 'border-slate-200 bg-slate-50 text-slate-700 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200'
      }`}
      role="status"
      aria-live="polite"
      title={detail}
    >
      <Globe2 className={`size-3.5 shrink-0 ${failed ? '' : 'text-emerald-600 dark:text-emerald-400'}`} />
      <span className="max-w-[10rem] truncate font-mono">{ipText}</span>
      {!failed && data && (
        <span className="hidden max-w-[12rem] truncate text-slate-400 dark:text-slate-500 md:inline">{data.routeLabel}</span>
      )}
      <button
        type="button"
        className="rounded p-0.5 text-slate-400 hover:bg-slate-200 hover:text-slate-600 disabled:cursor-not-allowed disabled:opacity-50 dark:hover:bg-slate-700 dark:hover:text-slate-200"
        disabled={loading}
        onClick={() => void refresh()}
        aria-label="刷新出口 IP"
      >
        <RefreshCw className={`size-3 ${loading ? 'animate-spin' : ''}`} />
      </button>
      {failed && (
        <button
          type="button"
          className="rounded border border-red-300 px-1 py-0.5 text-[10px] font-medium text-red-700 hover:bg-red-100 dark:border-red-800 dark:text-red-300 dark:hover:bg-red-950/50"
          onClick={handleDirect}
          aria-label="切到直连"
          title="代理不可用时临时直连；会暴露真实出口 IP"
        >
          直连
        </button>
      )}
      <button
        type="button"
        className="rounded p-0.5 text-slate-400 hover:bg-slate-200 hover:text-slate-600 dark:hover:bg-slate-700 dark:hover:text-slate-200"
        onClick={handleHide}
        aria-label="关闭出口 IP 展示"
      >
        <X className="size-3" />
      </button>
    </div>
  );
}
