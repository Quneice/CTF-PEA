import { useEffect } from 'react';
import { SlidersHorizontal } from 'lucide-react';
import CaptureCard from '@/components/settings/CaptureCard';
import ConcurrencyCard from '@/components/settings/ConcurrencyCard';
import EgressIpBanner from '@/components/settings/EgressIpBanner';
import McpServerCard from '@/components/settings/McpServerCard';
import ProxyCard from '@/components/settings/ProxyCard';
import ProxyPoolCard from '@/components/settings/ProxyPoolCard';
import PublicServerCard from '@/components/settings/PublicServerCard';
import PythonCard from '@/components/settings/PythonCard';
import SearchEngineCard from '@/components/settings/SearchEngineCard';
import UpdateDisabledCard from '@/components/settings/UpdateDisabledCard';
import WebSearchCard from '@/components/settings/WebSearchCard';
import { useSystemSettingsStore } from '@/stores/useSystemSettingsStore';

// 系统设置页(对照 up:web/src/app/(main)/system/settings/page.tsx,1889 行,裁剪版):
// - 出口 IP 横幅(show_egress_ip 开启时,上游 egress-ip-banner 语义)
// - 卡片:流量捕获 / 全局出口代理 / 代理池 / 网络搜索 / 并发 / Python 解释器 /
//   MCP 服务端(供外部 agent 连桌面版)/ 软件更新(静态说明:桌面版不支持在线更新)
// - 非目标裁剪:HTTP Basic Auth 卡不实现;update 端点不发任何请求;
//   worker_pools 分配、约束注入范围、noa 压缩、推送全局项等开关由对应域页承担(通知页已落地)
export default function SystemSettingsPage() {
  const load = useSystemSettingsStore((s) => s.load);
  const loading = useSystemSettingsStore((s) => s.loading);
  const settings = useSystemSettingsStore((s) => s.settings);
  const error = useSystemSettingsStore((s) => s.error);

  useEffect(() => {
    void load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return (
    <div className="flex h-full min-h-0 w-full flex-col gap-2 p-2">
      <div>
        <h1 className="flex items-center gap-2 text-base font-semibold text-slate-800 dark:text-slate-100">
          <SlidersHorizontal className="size-4 text-emerald-600 dark:text-emerald-400" /> 系统设置
        </h1>
        <p className="text-xs text-slate-400 dark:text-slate-500">流量捕获、出口代理与代理池、网络搜索、搜索引擎凭据、并发、MCP 服务端等全局配置</p>
      </div>

      <EgressIpBanner />

      {error && <p className="text-sm text-red-600 dark:text-red-400">{error}</p>}
      {/* 出口 IP 横幅的 10s 轮询会触发 load():只有首次(尚无数据)才显示加载态,避免闪烁 */}
      {loading && !settings && <p className="text-sm text-slate-500 dark:text-slate-400">加载设置中…</p>}

      <div className="flex flex-col gap-4">
        <CaptureCard />
        <ProxyCard />
        <ProxyPoolCard />
        <WebSearchCard />
        <SearchEngineCard />
        <ConcurrencyCard />
        <PublicServerCard />
        <PythonCard />
        <McpServerCard />
        <UpdateDisabledCard />
      </div>
    </div>
  );
}
