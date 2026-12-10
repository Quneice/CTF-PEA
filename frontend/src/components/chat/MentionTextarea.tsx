import { useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type TextareaHTMLAttributes } from 'react';
import { AtSign } from 'lucide-react';
import { activeMention, parseMentions, type MentionAgent } from '@/lib/mentions';

// MentionTextarea — 带 @agent 提及自动补全的输入框(T25 chat 升级)。
// 语义对照 up:web/src/components/mention-textarea.tsx,数据源收敛为 agents 列表
// (桌面 chat 按 agent key 提及,server 无需 /api/chat/mentions 资产检索):
// - caret 落在 `@query` token 内(边界规则见 lib/mentions.activeMention)→ 弹候选
// - ↑↓ 移动、Enter/Tab 选中、Escape 关闭;候选打开时 Enter 只补全不透传(不误发送)
// - 输入法组字中(isComposing/keyCode 229)一律透传,不劫持按键
// - 已选提及渲染 chips,可单独移除

interface MentionTextareaProps
  extends Pick<
    TextareaHTMLAttributes<HTMLTextAreaElement>,
    'placeholder' | 'disabled' | 'rows' | 'id' | 'onPaste'
  > {
  value: string;
  onValueChange: (value: string) => void;
  /** 提及候选(chat 页 = 可对话 agent) */
  agents: MentionAgent[];
  /** aria-label(无障碍/测试定位) */
  ariaLabel?: string;
  className?: string;
  /** 补全不消费时的按键透传(发送键位判断在调用方) */
  onKeyDown?: (e: ReactKeyboardEvent<HTMLTextAreaElement>) => void;
}

function filterAgents(agents: MentionAgent[], query: string): MentionAgent[] {
  const q = query.trim().toLowerCase();
  const hit = agents.filter(
    (a) => a.key.toLowerCase().includes(q) || a.name.toLowerCase().includes(q),
  );
  // key 前缀命中优先,其余按传入顺序
  return [...hit].sort((a, b) => Number(b.key.toLowerCase().startsWith(q)) - Number(a.key.toLowerCase().startsWith(q)));
}

export default function MentionTextarea({
  value,
  onValueChange,
  agents,
  ariaLabel,
  className,
  onKeyDown,
  ...rest
}: MentionTextareaProps) {
  const taRef = useRef<HTMLTextAreaElement>(null);
  const composing = useRef(false);
  const [caret, setCaret] = useState<number | null>(null);
  const [dismissed, setDismissed] = useState(false);
  const [activeIndex, setActiveIndex] = useState(0);

  const active = caret === null ? null : activeMention(value, caret);
  const candidates = active ? filterAgents(agents, active.query) : [];
  const open = !!active && !dismissed && !rest.disabled && candidates.length > 0;
  // 已选提及 chips(渲染层与 lib/mentions 同源解析)
  const selected = parseMentions(value, agents);

  function replaceActive(agent: MentionAgent) {
    if (!active) return;
    const token = `@${agent.key} `;
    const next = value.slice(0, active.start) + token + value.slice(active.end);
    const nextCaret = active.start + token.length;
    onValueChange(next);
    setCaret(nextCaret);
    setDismissed(true);
    setActiveIndex(0);
    requestAnimationFrame(() => {
      taRef.current?.focus();
      taRef.current?.setSelectionRange(nextCaret, nextCaret);
    });
  }

  function choose(index: number) {
    const agent = candidates[index];
    if (agent) replaceActive(agent);
  }

  function keyDown(e: ReactKeyboardEvent<HTMLTextAreaElement>) {
    if (composing.current || e.nativeEvent.isComposing || e.nativeEvent.keyCode === 229) {
      onKeyDown?.(e);
      return;
    }
    if (open) {
      if (e.key === 'Escape') {
        e.preventDefault();
        setDismissed(true);
        return;
      }
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault();
        const count = candidates.length;
        setActiveIndex((i) => (i + (e.key === 'ArrowDown' ? 1 : count - 1)) % count);
        return;
      }
      if ((e.key === 'Enter' || e.key === 'Tab') && !e.shiftKey && !e.ctrlKey && !e.metaKey) {
        e.preventDefault();
        choose(Math.min(activeIndex, candidates.length - 1));
        return;
      }
    }
    onKeyDown?.(e);
  }

  return (
    <div className="relative min-w-0 flex-1 self-stretch">
      <textarea
        {...rest}
        ref={taRef}
        value={value}
        aria-label={ariaLabel ?? '输入消息'}
        aria-autocomplete="list"
        aria-expanded={open}
        className={className}
        onChange={(e) => {
          onValueChange(e.target.value);
          setCaret(e.target.selectionStart);
          setDismissed(false);
          setActiveIndex(0);
        }}
        onSelect={(e) => setCaret(e.currentTarget.selectionStart)}
        onCompositionStart={() => {
          composing.current = true;
        }}
        onCompositionEnd={() => {
          composing.current = false;
        }}
        onKeyDown={keyDown}
      />
      {open && (
        <ul
          role="listbox"
          aria-label="提及候选"
          className="absolute bottom-full left-0 z-50 mb-1 max-h-56 w-64 overflow-y-auto rounded-lg border border-slate-200 bg-white py-1 shadow-lg dark:border-slate-700 dark:bg-slate-900"
        >
          {candidates.map((a, i) => (
            <li key={a.key}>
              <button
                type="button"
                role="option"
                aria-selected={i === activeIndex}
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => choose(i)}
                className={`flex w-full items-center gap-2 px-2.5 py-1.5 text-left text-sm hover:bg-slate-100 dark:hover:bg-slate-800 ${
                  i === activeIndex ? 'bg-slate-100 dark:bg-slate-800' : ''
                }`}
              >
                <AtSign className="h-3.5 w-3.5 shrink-0 text-emerald-500" />
                <span className="min-w-0 flex-1 truncate text-slate-700 dark:text-slate-200">{a.name}</span>
                <span className="shrink-0 font-mono text-[11px] text-slate-400 dark:text-slate-500">@{a.key}</span>
              </button>
            </li>
          ))}
        </ul>
      )}
      {selected.length > 0 && (
        <div className="mt-1 flex flex-wrap items-center gap-1">
          {selected.map((m) => (
            <span
              key={`${m.start}:${m.key}`}
              className="inline-flex items-center gap-1 rounded-full bg-emerald-50 px-2 py-0.5 text-[11px] font-medium text-emerald-700 dark:bg-emerald-900/40 dark:text-emerald-300"
            >
              @{m.key}
              <button
                type="button"
                aria-label={`移除提及 @${m.key}`}
                disabled={rest.disabled}
                onClick={() => {
                  onValueChange(value.slice(0, m.start) + value.slice(m.end));
                  setCaret(null);
                }}
                className="text-emerald-500 hover:text-emerald-700 disabled:opacity-40 dark:hover:text-emerald-200"
              >
                ×
              </button>
            </span>
          ))}
        </div>
      )}
    </div>
  );
}
