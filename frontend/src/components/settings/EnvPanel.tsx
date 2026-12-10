import { CheckCircle2, ExternalLink, XCircle } from 'lucide-react';
import type { EnvTool } from '@/stores/useEnvStore';

// 未安装时的官方下载指引(保持与探测项一一对应)。
const INSTALL_HINTS: Record<string, string> = {
  node: 'https://nodejs.org/ — Node.js 运行时(部分工具脚本需要)',
  npx: 'https://nodejs.org/ — 随 Node.js 一同安装',
  python: 'https://www.python.org/downloads/ — Python 解释器(自定义工具需要)',
  curl: 'https://curl.se/download.html — HTTP 命令行工具',
};

const LABELS: Record<string, string> = {
  node: 'Node.js',
  npx: 'npx',
  python: 'Python',
  curl: 'curl',
};

// 运行环境面板:展示后端探测到的依赖状态;缺失项给出官方安装指引。
export default function EnvPanel({ tools }: { tools: EnvTool[] }) {
  return (
    <div className="space-y-2 rounded-xl border border-slate-200 bg-white p-4 dark:border-slate-800 dark:bg-slate-900">
      <h2 className="mb-1 text-base font-semibold">运行环境</h2>
      <p className="mb-2 text-xs text-slate-500 dark:text-slate-400">
        CTF-PENTEST 的部分工具依赖外部运行时。检测由后端在本机执行,结果仅供安装参考,不影响已可用功能。
      </p>
      {tools.map((t) => (
        <div key={t.name} className="flex items-center justify-between gap-3 py-1.5">
          <div className="flex min-w-0 items-center gap-2.5">
            {t.found ? (
              <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-500" />
            ) : (
              <XCircle className="h-4 w-4 shrink-0 text-slate-400" />
            )}
            <span className="text-sm font-medium">{LABELS[t.name] ?? t.name}</span>
            {t.found && <span className="text-xs text-slate-500 dark:text-slate-400">{t.version}</span>}
            {t.found && (
              <span className="truncate text-xs text-slate-400" title={t.path}>
                {t.path}
              </span>
            )}
          </div>
          <div className="shrink-0">
            {t.found ? (
              <span className="rounded-full bg-emerald-500/10 px-2 py-0.5 text-xs text-emerald-600 dark:text-emerald-400">
                可用
              </span>
            ) : (
              <a
                href={INSTALL_HINTS[t.name]?.split(' — ')[0] ?? '#'}
                target="_blank"
                rel="noreferrer"
                className="flex items-center gap-1 rounded-full bg-amber-500/10 px-2 py-0.5 text-xs text-amber-600 hover:underline dark:text-amber-400"
              >
                未安装
                <ExternalLink className="h-3 w-3" />
              </a>
            )}
          </div>
        </div>
      ))}
      {tools.some((t) => !t.found) && (
        <div className="mt-2 space-y-1 border-t border-slate-100 pt-2 text-xs text-slate-500 dark:border-slate-800 dark:text-slate-400">
          {tools
            .filter((t) => !t.found && INSTALL_HINTS[t.name])
            .map((t) => (
              <p key={t.name}>{INSTALL_HINTS[t.name]}</p>
            ))}
        </div>
      )}
    </div>
  );
}
