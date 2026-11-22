import { useEffect } from 'react';
import { useSessionsStore } from '@/stores/useSessionsStore';
import type { TaskTabProps } from '@/components/task/tabRegistry';
import ActivityStream from './ActivityStream';
import SessionInput from './SessionInput';
import SessionTree from './SessionTree';

// 会话 tab(Phase 2 Task 5,整体替换 Phase 1 简版):
// 左侧会话树(主会话分段 + 计划 + Workers 意图子会话)+ 右侧消息流(SSE 实时 +
// 历史倒序分页)+ 主会话底部输入(Enter 发送 / 附件 / @提及)+ 意图控制 + 侧问。
// 数据面全部在 useSessionsStore(SSE 生命周期归 store:close 时关流清轮询)。

export default function SessionsTab({ taskId }: TaskTabProps) {
  const open = useSessionsStore((s) => s.open);
  const close = useSessionsStore((s) => s.close);

  useEffect(() => {
    void open(taskId);
    return () => useSessionsStore.getState().close();
  }, [taskId, open, close]);

  return (
    <div className="flex h-full min-h-0 flex-col gap-4 lg:flex-row">
      <div className="w-full shrink-0 lg:h-full lg:w-72">
        <SessionTree />
      </div>
      <div className="flex min-h-[24rem] min-w-0 flex-1 flex-col lg:h-full lg:min-h-0">
        <ActivityStream taskId={taskId} />
        <SessionInput />
      </div>
    </div>
  );
}
