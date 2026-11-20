import { useEffect, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import MessageList from '@/components/chat/MessageList';
import ChatInput from '@/components/chat/ChatInput';
import { api } from '@/lib/api';
import { useChatStore } from '@/stores/useChatStore';

interface TaskLite {
  id: string;
  name: string;
}

// chat 页:任务主 Agent 编排会话。?task=<id> 优先;否则取当前活动任务或最新任务。
export default function ChatPage() {
  const [params, setParams] = useSearchParams();
  const { taskId, messages, running, error, open, send, stop } = useChatStore();
  const [tasks, setTasks] = useState<TaskLite[]>([]);

  useEffect(() => {
    void api<{ tasks: TaskLite[]; active: string }>('/api/tasks').then((r) => {
      const list = (r.tasks ?? []).map((t) => ({ id: t.id, name: t.name || '未命名任务' }));
      setTasks(list);
      const fromUrl = params.get('task');
      const known = fromUrl && list.some((t) => t.id === fromUrl) ? fromUrl : null;
      const picked = known ?? (r.active && list.some((t) => t.id === r.active) ? r.active : list[0]?.id ?? null);
      if (picked && picked !== taskId) {
        void useChatStore.getState().open(picked);
        setParams({ task: picked }, { replace: true });
      }
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // 卸载时关流(保留消息)
  useEffect(() => () => useChatStore.getState().close(), []);

  const onPick = (id: string) => {
    if (id !== taskId) {
      void open(id);
      setParams({ task: id }, { replace: true });
    }
  };

  return (
    <div className="flex h-full flex-col">
      {/* 任务选择条 */}
      <div className="flex h-10 shrink-0 items-center gap-2 border-b border-slate-200 bg-white px-4 dark:border-slate-800 dark:bg-slate-900">
        <span className="text-xs text-slate-500 dark:text-slate-400">任务</span>
        <select
          value={taskId ?? ''}
          onChange={(e) => onPick(e.target.value)}
          className="max-w-xs rounded-md border border-slate-300 bg-white px-2 py-1 text-sm dark:border-slate-700 dark:bg-slate-800"
        >
          {tasks.length === 0 && <option value="">暂无任务</option>}
          {tasks.map((t) => (
            <option key={t.id} value={t.id}>
              {t.name}
            </option>
          ))}
        </select>
        {running && <span className="animate-pulse text-xs text-emerald-500">● 运行中</span>}
      </div>

      {tasks.length === 0 ? (
        <div className="flex flex-1 items-center justify-center text-sm text-slate-500 dark:text-slate-400">
          还没有任务。请先在「任务」页创建任务,再与主 Agent 对话。
        </div>
      ) : (
        <>
          <div className="min-h-0 flex-1 overflow-auto">
            <MessageList messages={messages} running={running} />
          </div>
          {error && <p className="shrink-0 px-4 py-1 text-xs text-red-500">{error}</p>}
          <ChatInput
            disabled={!taskId}
            running={running}
            onSend={(t) => void send(t)}
            onStop={() => void stop()}
          />
        </>
      )}
    </div>
  );
}
