import { useRef, type ClipboardEvent } from 'react';
import { Loader2, Paperclip, Send, Square, X } from 'lucide-react';
import MentionTextarea from '@/components/chat/MentionTextarea';
import { shouldSubmitOnKey, useChatSendMode } from '@/lib/chatSendMode';
import type { ChatAttachment } from '@/lib/types';
import type { MentionAgent } from '@/lib/mentions';

// 输入区(受控):发送键位由 chatSendMode 决定(Enter / Ctrl+Enter,默认 Enter 发送
// Shift+Enter 换行);@提及自动补全(MentionTextarea);方式1 附件回形针(先传后发,
// chips 可移除);running 时发送按钮变停止。
// onSend 由调用方决定清空/保留输入(受控 value,发送失败不吞文本)。

function fmtSize(n: number): string {
  if (n >= 1 << 20) return `${(n / (1 << 20)).toFixed(1)} MB`;
  if (n >= 1 << 10) return `${(n / (1 << 10)).toFixed(1)} KB`;
  return `${n} B`;
}

export interface ChatInputProps {
  value: string;
  onChange: (v: string) => void;
  /** 发送(受控 value 由调用方清空/恢复;发送失败不吞文本) */
  onSend: () => void | boolean | Promise<boolean>;
  onStop: () => void;
  running: boolean;
  disabled?: boolean;
  stopDisabled?: boolean;
  placeholder?: string;
  /** @提及 候选 */
  agents?: MentionAgent[];
  /** 待发送附件(已上传)chips */
  attachments?: ChatAttachment[];
  onPickFiles?: (files: File[]) => void;
  onRemoveAttachment?: (path: string) => void;
  uploading?: boolean;
  /** 停止中(停止按钮转圈) */
  stopping?: boolean;
}

export default function ChatInput({
  value,
  onChange,
  onSend,
  onStop,
  running,
  disabled,
  stopDisabled,
  placeholder,
  agents,
  attachments,
  onPickFiles,
  onRemoveAttachment,
  uploading,
  stopping,
}: ChatInputProps) {
  const sendMode = useChatSendMode();
  const fileInputRef = useRef<HTMLInputElement>(null);
  const atts = attachments ?? [];

  const submit = () => {
    if (disabled) return;
    void onSend();
  };

  // 粘贴文件直传(与任务 console 同手感):clipboard 里有文件即视为选文件
  const onPaste = (e: ClipboardEvent<HTMLTextAreaElement>) => {
    const files = Array.from(e.clipboardData?.files ?? []);
    if (files.length > 0 && onPickFiles) {
      e.preventDefault();
      onPickFiles(files);
    }
  };

  return (
    <div className="shrink-0 border-t border-slate-200 bg-white p-3 dark:border-slate-800 dark:bg-slate-900">
      {atts.length > 0 && (
        <div className="mb-2 flex flex-wrap gap-1.5">
          {atts.map((a) => (
            <span
              key={a.path}
              title={a.path}
              className="flex items-center gap-1.5 rounded-md border border-slate-200 bg-slate-50 px-2 py-1 text-xs text-slate-600 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-300"
            >
              <Paperclip className="h-3 w-3 shrink-0 text-emerald-500" />
              <span className="max-w-[160px] truncate font-medium">{a.name}</span>
              <span className="shrink-0 opacity-70">{fmtSize(a.size)}</span>
              {onRemoveAttachment && (
                <button
                  type="button"
                  aria-label={`移除附件 ${a.name}`}
                  className="ml-0.5 text-slate-400 hover:text-slate-600 dark:hover:text-slate-300"
                  onClick={() => onRemoveAttachment(a.path)}
                >
                  <X className="h-3 w-3" />
                </button>
              )}
            </span>
          ))}
        </div>
      )}
      <div className="flex items-end gap-2">
        {onPickFiles && (
          <>
            <input
              ref={fileInputRef}
              type="file"
              multiple
              className="hidden"
              onChange={(e) => {
                // FileList 与 input 活绑定:先快照成数组再清 value,否则异步恢复时拿到空列表
                const picked = Array.from(e.target.files ?? []);
                e.target.value = '';
                if (picked.length > 0) onPickFiles(picked);
              }}
            />
            <button
              type="button"
              onClick={() => fileInputRef.current?.click()}
              disabled={disabled || uploading}
              title="上传附件"
              aria-label="上传附件"
              className="flex h-[44px] w-9 shrink-0 items-center justify-center rounded-lg border border-slate-300 text-slate-500 hover:bg-slate-100 disabled:opacity-50 dark:border-slate-700 dark:text-slate-400 dark:hover:bg-slate-800"
            >
              {uploading ? <Loader2 className="h-4 w-4 animate-spin" /> : <Paperclip className="h-4 w-4" />}
            </button>
          </>
        )}
        <MentionTextarea
          value={value}
          onValueChange={onChange}
          agents={agents ?? []}
          rows={2}
          disabled={disabled}
          placeholder={placeholder ?? '输入消息…(Enter 发送,Shift+Enter 换行)'}
          ariaLabel="输入消息"
          onPaste={onPaste}
          className="max-h-40 min-h-[44px] w-full resize-y rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm outline-none focus:border-emerald-500 disabled:opacity-50 dark:border-slate-700 dark:bg-slate-800"
          onKeyDown={(e) => {
            if (shouldSubmitOnKey(e, sendMode)) {
              e.preventDefault();
              submit();
            }
          }}
        />
        {running ? (
          <button
            type="button"
            onClick={onStop}
            disabled={stopDisabled}
            aria-label="停止"
            title="停止本轮"
            className="flex h-[44px] shrink-0 items-center gap-1.5 rounded-lg bg-red-600 px-4 text-sm text-white hover:bg-red-500 disabled:opacity-50"
          >
            {stopping ? <Loader2 className="h-4 w-4 animate-spin" /> : <Square className="h-4 w-4" />}
            停止
          </button>
        ) : (
          <button
            type="button"
            onClick={submit}
            disabled={disabled || (!value.trim() && atts.length === 0)}
            aria-label="发送"
            title="发送"
            className="flex h-[44px] shrink-0 items-center gap-1.5 rounded-lg bg-emerald-600 px-4 text-sm text-white hover:bg-emerald-500 disabled:opacity-50"
          >
            <Send className="h-4 w-4" />
          </button>
        )}
      </div>
    </div>
  );
}
