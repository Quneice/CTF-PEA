import { Camera, CameraOff } from 'lucide-react';
import { useSystemSettingsStore } from '@/stores/useSystemSettingsStore';
import { useToastStore } from '@/stores/useToastStore';

// 顶栏捕获开关:复用 traffic_capture 设置。
// - 开:agent 的 HTTP(S) 出网经捕获感知转发器 → MITM 录制
// - 关:同一转发器改走全局代理/直连,运行中的脚本在下一次连接即切换
// 状态常驻可见,避免「启动浏览器自动开启捕获」后一直是抓包态却无感知。
export default function CaptureChip() {
  const settings = useSystemSettingsStore((s) => s.settings);
  const saving = useSystemSettingsStore((s) => s.saving);
  const save = useSystemSettingsStore((s) => s.save);
  const push = useToastStore((s) => s.push);

  if (!settings) return null;
  const on = !!settings.trafficCapture;

  const toggle = () => {
    save({ trafficCapture: !on })
      .then(() =>
        push(on ? '已关闭流量捕获（agent 出网不再经过 MITM）' : '已开启流量捕获', 'success'),
      )
      .catch(() => push(useSystemSettingsStore.getState().error || '保存失败', 'error'));
  };

  return (
    <button
      type="button"
      onClick={toggle}
      disabled={saving}
      aria-pressed={on}
      aria-label={on ? '关闭流量捕获' : '开启流量捕获'}
      title={
        on
          ? 'agent 的 HTTP(S) 流量经内置 MITM 录制；高并发探测建议关闭'
          : 'agent 的 HTTP(S) 流量直连或走全局代理，不经过 MITM；点击开启录制'
      }
      className={`flex items-center gap-1.5 rounded-md border px-2 py-1 text-xs transition-colors disabled:cursor-not-allowed disabled:opacity-60 ${
        on
          ? 'border-amber-300 bg-amber-50 text-amber-700 hover:bg-amber-100 dark:border-amber-800 dark:bg-amber-950/40 dark:text-amber-300 dark:hover:bg-amber-900/40'
          : 'border-slate-200 bg-slate-50 text-slate-600 hover:bg-slate-100 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-300 dark:hover:bg-slate-700'
      }`}
    >
      {on ? <Camera className="size-3.5 shrink-0" /> : <CameraOff className="size-3.5 shrink-0" />}
      <span>抓包 {on ? '开' : '关'}</span>
    </button>
  );
}
