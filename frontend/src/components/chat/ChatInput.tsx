import { useState } from 'react';
import { Send, Square } from 'lucide-react';

// 输入框:Enter 发送,Shift+Enter 换行;running 时提供停止按钮。
// onSend 返回 false(发送被拒/失败)时保留输入,避免用户文本被吞。
export default function ChatInput({
  disabled,
  running,
  onSend,
  onStop,
}: {
  disabled?: boolean;
  running: boolean;
  onSend: (text: string) => boolean | Promise<boolean>;
  onStop: () => void;
}) {
  const [text, setText] = useState('');

  const submit = () => {
    const t = text.trim();
    if (!t) return;
    const r = onSend(t);
    if (r && typeof r === 'object' && typeof r.then === 'function') {
      void Promise.resolve(r).then((ok) => {
        if (ok) setText('');
      });
    } else if (r) {
      setText('');
    }
  };

  return (
    <div className="flex shrink-0 items-end gap-2 border-t border-slate-200 bg-white p-3 dark:border-slate-800 dark:bg-slate-900">
      <textarea
        value={text}
        onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && !e.shiftKey) {
            e.preventDefault();
            submit();
          }
        }}
        rows={2}
        disabled={disabled}
        placeholder={disabled ? '选择任务后开始对话' : '发送给主 Agent…(Enter 发送,Shift+Enter 换行)'}
        className="max-h-40 min-h-[44px] flex-1 resize-y rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm outline-none focus:border-emerald-500 disabled:opacity-50 dark:border-slate-700 dark:bg-slate-800"
      />
      {running ? (
        <button
          type="button"
          onClick={onStop}
          className="flex h-[44px] items-center gap-1.5 rounded-lg bg-red-600 px-4 text-sm text-white hover:bg-red-500"
        >
          <Square className="h-4 w-4" />
          停止
        </button>
      ) : (
        <button
          type="button"
          onClick={submit}
          disabled={disabled || !text.trim()}
          className="flex h-[44px] items-center gap-1.5 rounded-lg bg-emerald-600 px-4 text-sm text-white hover:bg-emerald-500 disabled:opacity-50"
        >
          <Send className="h-4 w-4" />
          发送
        </button>
      )}
    </div>
  );
}
