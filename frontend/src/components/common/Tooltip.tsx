import type { ReactNode } from 'react';

interface TooltipProps {
  label: string;
  children: ReactNode;
}

/** 悬浮提示:纯 CSS(group-hover)实现,无 JS 状态。 */
export default function Tooltip({ label, children }: TooltipProps) {
  return (
    <span className="group relative inline-flex">
      {children}
      <span className="pointer-events-none absolute left-1/2 top-full z-50 mt-1 -translate-x-1/2 whitespace-nowrap rounded-md border border-slate-700 bg-slate-900 px-2 py-1 text-xs text-slate-100 opacity-0 transition-opacity group-hover:opacity-100">
        {label}
      </span>
    </span>
  );
}
