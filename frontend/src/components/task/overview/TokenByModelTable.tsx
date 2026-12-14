import { Coins } from 'lucide-react';
import ResizableTable from '@/components/common/ResizableTable';
import { formatTokens } from '@/lib/formatters';
import { useTaskOverviewStore } from '@/stores/useTaskOverviewStore';

// Token 用量(按模型)+ LLM 解析展示(语义对照 up:overview-tab 的按模型 token 卡)。
// 数据来自常开的 llm_usage 计量账本(逐次精确,含失败调用),无需开启录制;
// 缓存命中率 = cache_read / input(input 已含 cache_read 子集,比值在 0–100%)。
// 附任务三个角色的 LLM 解析结果(agent 绑定 → 任务配置链 → 全局/环境)。

/** 缓存命中率:无输入给 —。 */
function cacheHitRate(cacheRead: number, input: number): string {
  if (input <= 0) return '—';
  return Math.round((cacheRead / input) * 100) + '%';
}

// T6 解析映射(LlmChainCard 复用,勿另立副本):角色名与解析来源的中文标签
export const ROLE_LABEL: Record<string, string> = {
  mainagent: '主 Agent',
  planner: '规划者',
  worker: 'Worker',
};

export const SOURCE_LABEL: Record<string, string> = {
  agent_binding: 'Agent 绑定',
  task_chain: '任务配置链',
  global_profile: '全局配置',
  environment: '环境变量',
  global: '未配置',
};

function ResolutionRow({ role }: { role: string }) {
  const resolution = useTaskOverviewStore((s) => s.llmResolution[role]);
  if (!resolution) return null;
  const label = resolution.name || '默认配置';
  const detail = [resolution.format, resolution.model].filter(Boolean).join(' / ');
  return (
    <div className="flex flex-wrap items-center gap-2 text-xs">
      <span className="w-16 shrink-0 text-slate-400 dark:text-slate-500">{ROLE_LABEL[role] ?? role}</span>
      <span className="font-medium">{label}</span>
      {detail && <span className="font-mono text-slate-500 dark:text-slate-400">{detail}</span>}
      <span className="rounded bg-slate-100 px-1.5 py-0.5 text-slate-500 dark:bg-slate-800 dark:text-slate-400">
        {SOURCE_LABEL[resolution.source] ?? resolution.source}
      </span>
      {resolution.available ? (
        <span className="text-emerald-600 dark:text-emerald-400">可用</span>
      ) : (
        <span className="text-red-500" title={resolution.reason}>
          {resolution.reason || '不可用'}
        </span>
      )}
    </div>
  );
}

export default function TokenByModelTable() {
  const tokenByModel = useTaskOverviewStore((s) => s.tokenByModel);

  const totals = tokenByModel.reduce(
    (acc, m) => {
      acc.calls += m.calls;
      acc.input += m.inputTokens;
      acc.output += m.outputTokens;
      acc.cacheRead += m.cacheReadTokens;
      acc.cacheWrite += m.cacheWriteTokens;
      return acc;
    },
    { calls: 0, input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
  );

  return (
    <div className="space-y-3 rounded-xl border border-slate-200 bg-white p-4 dark:border-slate-800 dark:bg-slate-900">
      <div className="flex items-center gap-2 text-sm font-semibold">
        <Coins className="h-4 w-4 text-amber-500" />
        Token 用量(按模型)
        {totals.calls > 0 && (
          <span className="text-xs font-normal text-slate-400 dark:text-slate-500">共 {totals.calls} 次调用</span>
        )}
      </div>

      {tokenByModel.length > 0 ? (
        <>
          {/* 合计总览 */}
          <div className="flex flex-wrap items-baseline gap-x-4 gap-y-1 text-sm">
            <span className="tabular-nums">
              <span className="text-slate-400 dark:text-slate-500">输入 </span>
              <span className="font-semibold">{formatTokens(totals.input)}</span>
            </span>
            <span className="tabular-nums">
              <span className="text-slate-400 dark:text-slate-500">输出 </span>
              <span className="font-semibold">{formatTokens(totals.output)}</span>
            </span>
            <span className="tabular-nums">
              <span className="text-slate-400 dark:text-slate-500">缓存读 </span>
              <span className="font-semibold">{formatTokens(totals.cacheRead)}</span>
            </span>
            <span className="tabular-nums">
              <span className="text-slate-400 dark:text-slate-500">缓存写 </span>
              <span className="font-semibold">{formatTokens(totals.cacheWrite)}</span>
            </span>
            <span className="tabular-nums">
              <span className="text-slate-400 dark:text-slate-500">命中率 </span>
              <span className="font-semibold text-emerald-600 dark:text-emerald-400">
                {cacheHitRate(totals.cacheRead, totals.input)}
              </span>
            </span>
          </div>
          {/* 按模型明细 */}
          <div className="overflow-x-auto">
            <ResizableTable tableId="token-by-model" className="w-full text-sm">
              <thead>
                <tr className="border-b border-slate-200 text-left text-xs text-slate-400 dark:border-slate-700 dark:text-slate-500">
                  <th className="py-1.5 pr-3 font-medium">模型</th>
                  <th className="py-1.5 pr-3 text-right font-medium">调用</th>
                  <th className="py-1.5 pr-3 text-right font-medium">输入</th>
                  <th className="py-1.5 pr-3 text-right font-medium">输出</th>
                  <th className="py-1.5 pr-3 text-right font-medium">缓存读</th>
                  <th className="py-1.5 text-right font-medium">命中率</th>
                </tr>
              </thead>
              <tbody>
                {tokenByModel.map((m) => (
                  <tr key={m.model} className="border-b border-slate-100 last:border-0 dark:border-slate-800">
                    <td className="max-w-[16rem] truncate py-1.5 pr-3 font-mono text-xs" title={m.model}>
                      {m.model}
                    </td>
                    <td className="py-1.5 pr-3 text-right tabular-nums">{m.calls}</td>
                    <td className="py-1.5 pr-3 text-right tabular-nums">{formatTokens(m.inputTokens)}</td>
                    <td className="py-1.5 pr-3 text-right tabular-nums">{formatTokens(m.outputTokens)}</td>
                    <td className="py-1.5 pr-3 text-right tabular-nums">{formatTokens(m.cacheReadTokens)}</td>
                    <td className="py-1.5 text-right tabular-nums text-emerald-600 dark:text-emerald-400">
                      {cacheHitRate(m.cacheReadTokens, m.inputTokens)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </ResizableTable>
          </div>
        </>
      ) : (
        <p className="text-sm text-slate-400 dark:text-slate-500">暂无调用记录,任务运行后这里会按模型聚合 token 用量。</p>
      )}

      {/* LLM 解析:三个角色各跑在哪个模型上(不可用给原因) */}
      <div className="space-y-1.5 border-t border-slate-200 pt-3 dark:border-slate-800">
        <p className="text-xs font-medium text-slate-400 dark:text-slate-500">LLM 解析</p>
        <div className="space-y-1">
          {['mainagent', 'planner', 'worker'].map((role) => (
            <ResolutionRow key={role} role={role} />
          ))}
        </div>
      </div>
    </div>
  );
}
