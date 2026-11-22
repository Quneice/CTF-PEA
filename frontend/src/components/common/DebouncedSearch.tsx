import { useEffect, useRef } from 'react';
import { Search } from 'lucide-react';

interface DebouncedSearchProps {
  value: string;
  onChange: (value: string) => void;
  onSearch: (value: string) => void;
  placeholder?: string;
}

const DEBOUNCE_MS = 300;

/** 搜索框:输入即时回调 onChange,停止输入 300ms 后回调 onSearch;Enter 立即搜索。 */
export default function DebouncedSearch({ value, onChange, onSearch, placeholder }: DebouncedSearchProps) {
  const timer = useRef<number | null>(null);
  // 定时器回调取最新 props(闭包陈旧防护)
  const latest = useRef({ value, onSearch });
  latest.current = { value, onSearch };

  useEffect(
    () => () => {
      if (timer.current != null) window.clearTimeout(timer.current);
    },
    [],
  );

  const schedule = () => {
    if (timer.current != null) window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => latest.current.onSearch(latest.current.value), DEBOUNCE_MS);
  };

  return (
    <div className="relative">
      <Search className="pointer-events-none absolute left-2.5 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
      <input
        type="text"
        className="input pl-8"
        value={value}
        placeholder={placeholder}
        onChange={(e) => {
          onChange(e.target.value);
          schedule();
        }}
        onKeyDown={(e) => {
          if (e.key !== 'Enter') return;
          if (timer.current != null) window.clearTimeout(timer.current);
          onSearch(value);
        }}
      />
    </div>
  );
}
