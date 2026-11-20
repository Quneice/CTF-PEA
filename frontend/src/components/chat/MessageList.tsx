import { useEffect, useRef } from 'react';
import { AlertTriangle, Bot, User, Wrench } from 'lucide-react';
import { renderMarkdown } from '@/lib/markdown';
import type { ChatMessage } from '@/stores/useChatStore';

// 消息流:user 右侧气泡;assistant 按动作类型分行。
// text/result(以及带 detail 的动作)走 markdown 渲染;.markdown-body 样式见 index.css。
export default function MessageList({ messages, running }: { messages: ChatMessage[]; running: boolean }) {
  const endRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    endRef.current?.scrollIntoView({ behavior: 'smooth', block: 'end' });
  }, [messages.length, running]);

  if (messages.length === 0 && !running) {
    return (
      <div className="flex h-full items-center justify-center text-sm text-slate-500 dark:text-slate-400">
        向主 Agent 发送消息开始对话
      </div>
    );
  }

  return (
    <div className="space-y-2 px-4 py-3">
      {messages.map((m) => {
        if (m.role === 'user') {
          return (
            <div key={m.seq} className="flex justify-end">
              <div className="max-w-[80%] rounded-xl bg-emerald-600 px-3 py-2 text-sm text-white">
                <pre className="whitespace-pre-wrap break-words font-sans">{m.summary}</pre>
              </div>
            </div>
          );
        }
        if (m.kind === 'tool_use' || m.kind === 'tool_result') {
          return (
            <div key={m.seq} className="flex items-center gap-2 text-xs text-slate-500 dark:text-slate-400">
              <Wrench className="h-3.5 w-3.5 shrink-0" />
              <span className="rounded bg-slate-100 px-1.5 py-0.5 font-mono dark:bg-slate-800">{m.tool || m.kind}</span>
              <span className="truncate">{m.summary}</span>
              {m.isError && <AlertTriangle className="h-3.5 w-3.5 shrink-0 text-red-500" />}
            </div>
          );
        }
        if (m.kind === 'thinking') {
          return (
            <div key={m.seq} className="text-xs italic text-slate-400 dark:text-slate-500">
              {m.summary}
            </div>
          );
        }
        // text / result / 其他带正文的类型
        const body = m.detail || m.summary;
        return (
          <div key={m.seq} className="flex gap-2">
            {m.kind === 'result' ? (
              <Bot className="mt-1 h-4 w-4 shrink-0 text-emerald-500" />
            ) : (
              <Bot className="mt-1 h-4 w-4 shrink-0 text-slate-400" />
            )}
            <div
              className={`markdown-body min-w-0 max-w-[85%] text-sm ${m.isError ? 'text-red-500' : ''}`}
              data-kind={m.kind}
            >
              {renderMarkdown(body)}
            </div>
          </div>
        );
      })}
      {running && (
        <div className="flex items-center gap-2 text-xs text-slate-400">
          <User className="h-3.5 w-3.5" />
          <span className="animate-pulse">主 Agent 处理中…</span>
        </div>
      )}
      <div ref={endRef} />
    </div>
  );
}
