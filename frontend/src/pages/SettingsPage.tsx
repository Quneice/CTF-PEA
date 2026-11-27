import { useEffect } from 'react';
import { Link } from 'react-router-dom';
import EnvPanel from '@/components/settings/EnvPanel';
import { useEnvStore } from '@/stores/useEnvStore';

// 基础设置页:LLM 配置入口 + 运行环境依赖检测。
// 其余上游 settings 开关(流量捕获/搜索 key 等)Phase 2 按需挂接。
export default function SettingsPage() {
  const { tools, loading, error, load } = useEnvStore();

  useEffect(() => {
    void load();
  }, [load]);

  return (
    <div className="mx-auto w-full max-w-3xl space-y-3 p-4">
      <h1 className="text-lg font-semibold">设置</h1>

      {/* 系统设置入口(Phase 2 系统设置挂 /system/settings) */}
      <div className="flex items-center justify-between rounded-xl border border-slate-200 bg-white p-4 dark:border-slate-800 dark:bg-slate-900">
        <div>
          <p className="text-sm font-medium">系统设置</p>
          <p className="text-xs text-slate-500 dark:text-slate-400">流量捕获、出口代理与代理池、网络搜索、并发、MCP 服务端</p>
        </div>
        <Link
          to="/system/settings"
          className="rounded-md border border-slate-300 px-3 py-1.5 text-sm text-slate-600 hover:bg-slate-100 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800"
        >
          前往配置
        </Link>
      </div>

      <div className="flex items-center justify-between rounded-xl border border-slate-200 bg-white p-4 dark:border-slate-800 dark:bg-slate-900">
        <div>
          <p className="text-sm font-medium">LLM 配置</p>
          <p className="text-xs text-slate-500 dark:text-slate-400">管理模型供应商、密钥与激活配置</p>
        </div>
        <Link
          to="/settings/llm"
          className="rounded-md border border-slate-300 px-3 py-1.5 text-sm text-slate-600 hover:bg-slate-100 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800"
        >
          前往配置
        </Link>
      </div>

      {error && <p className="text-sm text-red-500">{error}</p>}
      {loading && tools.length === 0 ? (
        <div className="rounded-xl border border-slate-200 bg-white p-8 text-center text-sm text-slate-500 dark:border-slate-800 dark:bg-slate-900">
          探测运行环境中…
        </div>
      ) : (
        <EnvPanel tools={tools} />
      )}
    </div>
  );
}
