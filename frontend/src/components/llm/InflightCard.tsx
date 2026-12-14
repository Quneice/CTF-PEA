import { useEffect } from 'react';
import { Activity } from 'lucide-react';
import ResizableTable from '@/components/common/ResizableTable';
import { useInflightStore, type InflightCall } from '@/stores/useInflightStore';
import { isStalled } from '@/lib/inflight';

// InflightCard — LLM 实时在途调用面板(挂在 LLM 记录页顶部)。
// 数据来自 useInflightStore(引用计数轮询 /api/llm/inflight,1s):本卡挂载即
// acquire('panel'),卸载 release——离开页面就停轮询,不留后台请求。
// 每行:配置/模型、发起者、会话/任务、状态、已耗时;连接中超 30s(还没收到第一个
// 流事件)标警示——这正是"看起来卡住了"的信号。调用结束即从面板消失,出现在下
// 方既有记录流里(注销与落库是同一时刻)。

const STATE_META: Record<InflightCall['state'], { label: string; cls: string }> = {
  streaming: { label: '生成中', cls: 'bg-emerald-500/10 text-emerald-600 dark:text-emerald-400' },
  connecting: { label: '连接中', cls: 'bg-sky-500/10 text-sky-600 dark:text-sky-400' },
};

function elapsedSecs(call: InflightCall): number {
  const started = Date.parse(call.startedAt);
  if (!Number.isFinite(started)) return 0;
  return Math.max(0, Math.floor((Date.now() - started) / 1000));
}

export default function InflightCard() {
  const calls = useInflightStore((s) => s.calls);

  useEffect(() => {
    useInflightStore.getState().acquire('panel');
    return () => useInflightStore.getState().release('panel');
  }, []);

  return (
    <div className="rounded-lg border border-slate-200 dark:border-slate-800">
      <div className="flex items-center gap-2 border-b border-slate-200 px-4 py-2 dark:border-slate-800">
        <Activity className="h-4 w-4 text-slate-500 dark:text-slate-400" />
        <h2 className="text-sm font-medium">实时调用</h2>
        {calls.length > 0 && (
          <span className="rounded-full bg-slate-100 px-2 py-0.5 text-xs text-slate-600 dark:bg-slate-800 dark:text-slate-300">
            {calls.length}
          </span>
        )}
      </div>
      {calls.length === 0 ? (
        <p className="px-4 py-3 text-xs text-slate-500 dark:text-slate-400">当前无进行中的调用</p>
      ) : (
        <ResizableTable tableId="llm-inflight" className="w-full text-left text-xs">
          <thead>
            <tr className="text-slate-500 dark:text-slate-400">
              <th className="px-4 py-1.5 font-medium">配置/模型</th>
              <th className="px-4 py-1.5 font-medium">发起者</th>
              <th className="px-4 py-1.5 font-medium">会话/任务</th>
              <th className="px-4 py-1.5 font-medium">状态</th>
              <th className="px-4 py-1.5 font-medium">耗时</th>
            </tr>
          </thead>
          <tbody>
            {calls.map((c) => {
              const stalled = isStalled(c, Date.now());
              const meta = STATE_META[c.state];
              return (
                <tr key={`${c.sessionId}/${c.startedAt}`} className="border-t border-slate-100 dark:border-slate-800/60">
                  <td className="px-4 py-1.5 font-mono">{c.profile ? `${c.profile}/${c.model}` : c.model}</td>
                  <td className="px-4 py-1.5">{c.worker || '—'}</td>
                  <td className="px-4 py-1.5 font-mono">
                    {c.sessionId || c.taskId || '—'}
                    {c.taskId && c.sessionId && c.taskId !== c.sessionId ? ` (${c.taskId})` : ''}
                  </td>
                  <td className="px-4 py-1.5">
                    <span className={`rounded-full px-2 py-0.5 ${meta.cls}`}>{meta.label}</span>
                    {stalled && <span className="ml-1.5 text-amber-600 dark:text-amber-400">疑似排队/限流</span>}
                  </td>
                  <td className={`px-4 py-1.5 ${stalled ? 'text-amber-600 dark:text-amber-400' : ''}`}>已 {elapsedSecs(c)}s</td>
                </tr>
              );
            })}
          </tbody>
        </ResizableTable>
      )}
    </div>
  );
}
