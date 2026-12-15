import { useEffect, useState } from 'react';
import { Globe2 } from 'lucide-react';
import SettingsCard from './SettingsCard';
import Switch from '@/components/common/Switch';
import { useTunStore } from '@/stores/useTunStore';
import { useToastStore } from '@/stores/useToastStore';

const CONFIRM_TEXT =
  '开启后整机流量将被 TUN 接管并弹出管理员授权；非 DNS UDP 将被阻断，代理不可用时直接阻断不会直连；LLM 保持现有直连/专用代理策略；mihomo/helper 异常退出时可能短暂恢复直连。继续？';

const POLL_MS = 3000;

// TUN 透明代理卡：托管 mihomo TUN（仅 Windows 桌面端）。
// 契约：GET /api/tun/status；POST /api/tun/enable；POST /api/tun/disable；
// PUT /api/tun/settings {mihomo_path}；错误 envelope {error, code} 由 ApiError 归一。
export default function TunCard() {
  const push = useToastStore((s) => s.push);
  const status = useTunStore((s) => s.status);
  const loading = useTunStore((s) => s.loading);
  const busy = useTunStore((s) => s.busy);
  const error = useTunStore((s) => s.error);
  const errorCode = useTunStore((s) => s.errorCode);
  const load = useTunStore((s) => s.load);
  const enable = useTunStore((s) => s.enable);
  const disable = useTunStore((s) => s.disable);
  const saveMihomoPath = useTunStore((s) => s.saveMihomoPath);
  const [path, setPath] = useState('');

  useEffect(() => {
    setPath(status?.mihomo_configured_path ?? status?.mihomo_path ?? '');
  }, [status?.mihomo_configured_path, status?.mihomo_path]);

  useEffect(() => {
    void load();
    const tick = () => {
      if (document.visibilityState === 'visible') void load();
    };
    const timer = window.setInterval(tick, POLL_MS);
    document.addEventListener('visibilitychange', tick);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', tick);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const unsupported = status !== null && !status.supported;
  const checked = !!status?.enabled || status?.state === 'active' || status?.state === 'error';

  const handleToggle = (next: boolean) => {
    if (next) {
      if (unsupported) return;
      if (!window.confirm(CONFIRM_TEXT)) return;
      enable()
        .then(() => push('TUN 透明代理已开启', 'success'))
        .catch(() => push(useTunStore.getState().error || '开启 TUN 失败', 'error'));
    } else {
      disable()
        .then(() => push('TUN 透明代理已关闭', 'success'))
        .catch(() => push(useTunStore.getState().error || '关闭 TUN 失败', 'error'));
    }
  };

  const handleDisable = () => {
    disable()
      .then(() => push('TUN 透明代理已关闭', 'success'))
      .catch(() => push(useTunStore.getState().error || '关闭 TUN 失败', 'error'));
  };

  const handleSavePath = () => {
    saveMihomoPath(path.trim())
      .then(() => push('mihomo 路径已保存', 'success'))
      .catch(() => push(useTunStore.getState().error || '保存路径失败', 'error'));
  };

  const shownError = error || status?.error || '';
  const shownCode = errorCode || status?.error_code || '';

  return (
    <SettingsCard
      title="TUN 透明代理（整机）"
      icon={Globe2}
      description="托管 mihomo TUN：整机 TCP/UDP/DNS 强制经当前全局代理/代理池出网（fail-closed），仅回环、控制通道、代理端点与 LLM 例外直连；非 DNS UDP 阻断。"
    >
      <div className="flex items-center justify-between gap-4">
        <div className="min-w-0">
          <p className="text-sm text-slate-700 dark:text-slate-200">
            TUN 状态：<span className="font-medium">{status ? status.state : loading ? '加载中' : '—'}</span>
          </p>
          {unsupported && (
            <p className="mt-1 text-xs text-amber-600 dark:text-amber-400">TUN 透明代理仅支持 Windows 桌面端</p>
          )}
          <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
            开启会整机接管并弹出管理员授权；代理不可用时直接阻断，不会静默直连。
          </p>
        </div>
        <Switch checked={checked} disabled={busy || loading || unsupported} onChange={handleToggle} />
      </div>

      {shownError && (
        <div className="rounded-lg border border-red-200 bg-red-50 p-2.5 text-xs text-red-700 dark:border-red-900/60 dark:bg-red-950/30 dark:text-red-300">
          {shownCode && <code className="mr-2 rounded bg-red-100 px-1 py-0.5 font-mono dark:bg-red-900/40">{shownCode}</code>}
          <span>{shownError}</span>
          {status?.state === 'error' && (
            <button
              type="button"
              className="ml-3 rounded border border-red-300 px-2 py-0.5 text-xs hover:bg-red-100 disabled:opacity-50 dark:border-red-800 dark:hover:bg-red-900/40"
              disabled={busy}
              onClick={handleDisable}
            >
              关闭 TUN
            </button>
          )}
        </div>
      )}

      {status && !unsupported && (
        <div className="grid grid-cols-2 gap-2 text-xs text-slate-600 dark:text-slate-300">
          <div className="flex items-center justify-between gap-2 rounded border border-slate-100 px-2 py-1.5 dark:border-slate-800">
            <span className="text-slate-400 dark:text-slate-500">mihomo 版本</span>
            <span className="font-mono">{status.mihomo_version || '—'}</span>
          </div>
          <div className="flex items-center justify-between gap-2 rounded border border-slate-100 px-2 py-1.5 dark:border-slate-800">
            <span className="text-slate-400 dark:text-slate-500">wintun.dll</span>
            <span className="font-mono">{status.wintun_ok ? '已就绪' : '缺失'}</span>
          </div>
          <div className="rounded border border-slate-100 px-2 py-1.5 font-mono dark:border-slate-800">
            helper PID {status.helper_pid ?? '—'}
          </div>
          <div className="rounded border border-slate-100 px-2 py-1.5 font-mono dark:border-slate-800">
            mihomo PID {status.mihomo_pid ?? '—'}
          </div>
          <div className="flex items-center justify-between gap-2 rounded border border-slate-100 px-2 py-1.5 dark:border-slate-800">
            <span className="text-slate-400 dark:text-slate-500">DNS 地址</span>
            <span className="font-mono">{status.dns_addr || '—'}</span>
          </div>
          <div className="flex items-center justify-between gap-2 rounded border border-slate-100 px-2 py-1.5 dark:border-slate-800">
            <span className="text-slate-400 dark:text-slate-500">上游代理</span>
            <span className="truncate font-mono">{status.upstream_proxy || '—'}</span>
          </div>
          <div className="rounded border border-slate-100 px-2 py-1.5 dark:border-slate-800">
            代理端点例外 {status.rules_summary?.exempt_proxy_endpoints ?? 0}
          </div>
          <div className="rounded border border-slate-100 px-2 py-1.5 dark:border-slate-800">
            本地代理进程例外 {status.rules_summary?.exempt_local_proxy_procs ?? 0}
          </div>
          <div className="rounded border border-slate-100 px-2 py-1.5 dark:border-slate-800">
            LLM 例外 {status.rules_summary?.exempt_llm_hosts ?? 0}
          </div>
        </div>
      )}

      {status && !unsupported && (
        <div className="flex items-end gap-2">
          <div className="grid flex-1 gap-1.5">
            <label htmlFor="tun-mihomo-path" className="text-xs text-slate-500 dark:text-slate-400">
              mihomo.exe 路径（留空自动探测：exe 同目录 → build/bin → PATH）
            </label>
            <input
              id="tun-mihomo-path"
              className="input"
              value={path}
              disabled={busy}
              placeholder="C:/tools/mihomo/mihomo.exe"
              onChange={(e) => setPath(e.target.value)}
            />
          </div>
          <button
            type="button"
            className="rounded-md border border-slate-200 px-3 py-1.5 text-xs text-slate-600 hover:bg-slate-50 disabled:opacity-50 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800"
            disabled={busy}
            onClick={handleSavePath}
          >
            保存路径
          </button>
        </div>
      )}

      <p className="text-xs text-slate-400 dark:text-slate-500">
        需将 mihomo.exe 与同目录 wintun.dll 放到应用目录或在上方指定路径，不会自动联网下载。关闭 TUN 或退出应用后自动恢复系统路由。
      </p>
    </SettingsCard>
  );
}
