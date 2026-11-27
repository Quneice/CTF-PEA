import { useEffect } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { ArrowLeft, Bot } from 'lucide-react';
import AgentEditor from '@/components/agents/AgentEditor';
import EmptyState from '@/components/common/EmptyState';
import { useAgentsStore } from '@/stores/useAgentsStore';

// Agent 独立编辑页(/agents/detail?key=,深链与外部跳转入口)。
// 对照上游 system/agents/detail/page.tsx(6997a46):主流程是列表页抽屉,本页以整宽复用
// 同一个 AgentEditor;无 key 时提示回列表。编辑器状态由 useAgentsStore 承载,key 变化时重开。

export default function AgentDetailPage() {
  const [params] = useSearchParams();
  const key = params.get('key') ?? '';
  const editorKey = useAgentsStore((s) => s.editorKey);

  useEffect(() => {
    if (key && editorKey !== key) void useAgentsStore.getState().openEditor(key);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);

  return (
    <div className="flex h-full min-h-0 flex-col gap-2 p-2">
      <div className="flex items-center gap-3">
        <Link
          to="/agents"
          className="rounded-md border border-slate-300 p-1.5 text-slate-600 hover:bg-slate-100 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800"
          title="返回 Agent 列表"
        >
          <ArrowLeft className="h-4 w-4" />
        </Link>
        <div className="flex items-center gap-2">
          <Bot className="h-5 w-5 text-slate-500 dark:text-slate-400" />
          <h1 className="text-lg font-semibold">Agent 编辑</h1>
          <span className="font-mono text-xs text-slate-500 dark:text-slate-400">{key || '(未指定 key)'}</span>
        </div>
      </div>

      <div className="flex min-h-0 flex-1 flex-col rounded-xl border border-slate-200 bg-white dark:border-slate-800 dark:bg-slate-900">
        {!key ? (
          <div className="p-6">
            <EmptyState
              icon={Bot}
              title="未指定 agent"
              hint="URL 需要 ?key= 参数"
              action={
                <Link
                  to="/agents"
                  className="rounded-md bg-emerald-600 px-3 py-1.5 text-sm text-white hover:bg-emerald-500"
                >
                  返回列表
                </Link>
              }
            />
          </div>
        ) : (
          <AgentEditor />
        )}
      </div>
    </div>
  );
}
