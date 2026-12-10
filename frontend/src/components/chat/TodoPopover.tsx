import { useCallback, useEffect, useState } from 'react';
import { ListTodo } from 'lucide-react';
import Popover from '@/components/common/Popover';

// TodoPopover — 会话里最新一次 TodoWrite 工具调用的待办清单展示。
// 语义移植 up:web/src/components/todo-popover.tsx:活动列表不带正文(detail 懒加载),
// 打开时按 seq 拉该条 detail(可能带 "TodoWrite " 前缀,取首个 '{' 起的 JSON),
// 解析 {todos:[{content,status}]} 纯前端渲染。调用方提供 seq + detail 拉取函数
// (chat 页 = GET /api/conversations/{id}/messages/{seq};数据源简单,不降级)。

interface TodoItem {
  content: string;
  status: string;
}

const MARK: Record<string, string> = { pending: '☐', in_progress: '▶', completed: '✔' };

export default function TodoPopover({
  seq,
  fetchDetail,
}: {
  /** 最近一次 TodoWrite 的活动 seq;null = 本会话还没有 TodoWrite(按钮禁用) */
  seq: number | null;
  fetchDetail: (seq: number) => Promise<string>;
}) {
  const [todos, setTodos] = useState<TodoItem[] | null>(null);
  const [loading, setLoading] = useState(false);
  const [err, setErr] = useState('');

  const load = useCallback(async () => {
    if (seq == null) return;
    setLoading(true);
    setErr('');
    try {
      const detail = await fetchDetail(seq);
      const start = detail.indexOf('{'); // detail 可能带 "TodoWrite " 前缀
      const parsed = JSON.parse(start >= 0 ? detail.slice(start) : detail) as { todos?: unknown };
      setTodos(Array.isArray(parsed?.todos) ? (parsed.todos as TodoItem[]) : []);
    } catch {
      setErr('Todo 解析失败');
      setTodos(null);
    } finally {
      setLoading(false);
    }
  }, [seq, fetchDetail]);

  // 最新 TodoWrite 变化(新一轮/新清单)即重拉:todo 随运行推进变化
  useEffect(() => {
    void load();
  }, [load]);

  const disabled = seq == null;
  return (
    <Popover
      align="right"
      trigger={
        <button
          type="button"
          disabled={disabled}
          title={disabled ? '本会话还没有 Todo 记录' : '最近的 Todo 清单'}
          className="flex items-center gap-0.5 text-[11px] text-slate-500 hover:text-emerald-600 disabled:pointer-events-none disabled:opacity-40 dark:text-slate-400 dark:hover:text-emerald-400"
        >
          <ListTodo className="h-3 w-3" />
          Todo
        </button>
      }
    >
      <div className="max-h-72 w-72 overflow-auto px-2 py-1">
        <p className="pb-1 text-[11px] font-medium text-slate-400 dark:text-slate-500">
          最近的 Todo{loading ? ' · 加载中' : ''}
        </p>
        {err && <p className="px-1 text-xs text-red-500">{err}</p>}
        {todos && todos.length === 0 && !loading && (
          <p className="px-1 text-xs text-slate-400 dark:text-slate-500">清单为空</p>
        )}
        <ul className="space-y-0.5">
          {(todos ?? []).map((t, i) => (
            <li
              key={`${i}:${t.content}`}
              className={`flex gap-1.5 px-1 text-xs text-slate-600 dark:text-slate-300 ${
                t.status === 'completed' ? 'text-slate-400 line-through dark:text-slate-500' : ''
              }`}
            >
              <span className="shrink-0">{MARK[t.status] ?? '☐'}</span>
              <span className="break-words">{t.content}</span>
            </li>
          ))}
        </ul>
      </div>
    </Popover>
  );
}
