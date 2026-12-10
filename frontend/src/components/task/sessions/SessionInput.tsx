import { useRef, useState } from 'react';
import { ArrowUp, Loader2, Paperclip, Square, X } from 'lucide-react';
import { parseSessionKey } from '@/lib/activityMerge';
import { useSessionsStore } from '@/stores/useSessionsStore';
import { parseMentions } from '@/lib/mentions';

// 主会话输入区(对照上游 InputGroup + MentionTextarea):
// Enter 发送 / Shift+Enter 换行;附件先 upload 随消息发送;@agent 提及高亮;
// 对话进行中(running)禁发并可停止(server POST /api/tasks/{id}/chat/stop)。

const MENTION_AGENTS = [
  { key: 'planner', name: '计划 Agent' },
  { key: 'mainagent', name: '主 Agent' },
  { key: 'goals', name: '目标 Agent' },
  { key: 'worker', name: 'Worker' },
];

/** @提及高亮:命中 parseMentions 的片段包上徽章样式。 */
function MentionPreview({ text }: { text: string }) {
  const mentions = parseMentions(text, MENTION_AGENTS);
  if (mentions.length === 0) return null;
  return (
    <div className="flex flex-wrap gap-1 px-1 pt-1 text-[11px] text-slate-400 dark:text-slate-500">
      <span>提及:</span>
      {mentions.map((m) => (
        <span
          key={`${m.start}-${m.key}`}
          className="rounded bg-emerald-500/10 px-1.5 py-0.5 font-mono text-emerald-600 dark:text-emerald-400"
        >
          @{m.key}
        </span>
      ))}
    </div>
  );
}

export default function SessionInput() {
  const activeKey = useSessionsStore((s) => s.activeKey);
  const sending = useSessionsStore((s) => s.sending);
  const stopping = useSessionsStore((s) => s.stopping);
  const chatRunning = useSessionsStore((s) => s.chatRunning);
  const sendMessage = useSessionsStore((s) => s.sendMessage);
  const stopChat = useSessionsStore((s) => s.stopChat);

  const [text, setText] = useState('');
  const [files, setFiles] = useState<File[]>([]);
  const fileInputRef = useRef<HTMLInputElement>(null);

  const busy = sending || chatRunning === true;
  const canSend = !busy && (text.trim().length > 0 || files.length > 0);

  const submit = () => {
    if (!canSend) return;
    const payload = text;
    const payloadFiles = files;
    setText('');
    setFiles([]);
    void sendMessage(payload, payloadFiles.length > 0 ? payloadFiles : undefined).then((ok) => {
      if (!ok) {
        setText(payload); // 失败回填,不丢用户输入
        setFiles(payloadFiles);
      }
    });
  };

  const onKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
      e.preventDefault();
      submit();
    }
  };

  const pickFiles = (list: FileList | null) => {
    if (!list || list.length === 0) return;
    setFiles((prev) => [...prev, ...Array.from(list)]);
    if (fileInputRef.current) fileInputRef.current.value = '';
  };

  // 只有主会话分段可以发消息;计划/Worker 会话只读(Worker 指挥归意图控制)
  if (parseSessionKey(activeKey).kind !== 'main') return null;

  return (
    <div className="shrink-0 border-t border-slate-200 p-3 dark:border-slate-800">
      {files.length > 0 && (
        <div className="mb-2 flex flex-wrap gap-1.5">
          {files.map((f, i) => (
            <span
              key={`${f.name}-${i}`}
              className="flex items-center gap-1.5 rounded-md border border-slate-200 bg-slate-50 px-2 py-1 text-xs dark:border-slate-700 dark:bg-slate-800"
              title={f.name}
            >
              <Paperclip className="h-3 w-3 text-emerald-500" />
              <span className="max-w-[160px] truncate">{f.name}</span>
              <button
                type="button"
                className="text-slate-400 hover:text-slate-600 dark:hover:text-slate-300"
                aria-label={`移除附件 ${f.name}`}
                onClick={() => setFiles((prev) => prev.filter((_, idx) => idx !== i))}
              >
                <X className="h-3 w-3" />
              </button>
            </span>
          ))}
        </div>
      )}
      <MentionPreview text={text} />
      <div className="mt-1 flex items-end gap-2">
        <input
          ref={fileInputRef}
          type="file"
          multiple
          className="hidden"
          onChange={(e) => pickFiles(e.target.files)}
        />
        <button
          type="button"
          onClick={() => fileInputRef.current?.click()}
          disabled={busy}
          title="添加附件"
          aria-label="添加附件"
          className="shrink-0 rounded-md border border-slate-300 p-2 text-slate-500 hover:bg-slate-100 disabled:opacity-50 dark:border-slate-600 dark:text-slate-400 dark:hover:bg-slate-800"
        >
          <Paperclip className="h-4 w-4" />
        </button>
        <textarea
          value={text}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={onKeyDown}
          rows={1}
          aria-label="给主 Agent 发消息"
          placeholder={busy ? '主 Agent 正在处理上一条消息…' : '给主 Agent 发消息,Enter 发送,Shift+Enter 换行,@agent 提及'}
          className="max-h-36 min-h-[2.25rem] flex-1 resize-y rounded-md border border-slate-300 px-2.5 py-1.5 text-sm focus:border-emerald-500 focus:outline-none disabled:opacity-60 dark:border-slate-600 dark:bg-slate-800"
        />
        {busy ? (
          <button
            type="button"
            onClick={() => void stopChat()}
            disabled={stopping}
            title="停止本轮"
            aria-label="停止本轮"
            className="shrink-0 rounded-md bg-red-600 p-2 text-white hover:bg-red-500 disabled:opacity-50"
          >
            {stopping ? <Loader2 className="h-4 w-4 animate-spin" /> : <Square className="h-4 w-4" />}
          </button>
        ) : (
          <button
            type="button"
            onClick={submit}
            disabled={!canSend}
            title="发送"
            aria-label="发送"
            className="shrink-0 rounded-md bg-emerald-600 p-2 text-white hover:bg-emerald-500 disabled:opacity-50"
          >
            {sending ? <Loader2 className="h-4 w-4 animate-spin" /> : <ArrowUp className="h-4 w-4" />}
          </button>
        )}
      </div>
    </div>
  );
}
