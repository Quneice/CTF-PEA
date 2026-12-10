import { useEffect, useRef, type ReactNode } from 'react';
import { pushEscLayer } from './escStack';

interface DrawerProps {
  open: boolean;
  onClose: () => void;
  title?: string;
  side?: 'right' | 'left';
  children: ReactNode;
  /** 面板宽度(CSS width 值);缺省 24rem */
  width?: string;
}

/** 抽屉:fixed 遮罩 + 贴边滑出面板;Esc / 点击遮罩关闭,点面板内容不关。
 *  Esc 走全局层栈(escStack):堆叠弹层时一次 Esc 只关最顶层(终审 I-3)。 */
export default function Drawer({ open, onClose, title, side = 'right', children, width = '24rem' }: DrawerProps) {
  // onClose 走 ref:父级每次渲染传新闭包时不得改变层栈顺序(层序 = open 顺序)
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;
  useEffect(() => {
    if (!open) return;
    return pushEscLayer(() => onCloseRef.current()); // 返回值即 release(close/卸载时出栈)
  }, [open]);

  if (!open) return null;
  return (
    <div className="fixed inset-0 z-50 bg-black/50" onClick={onClose}>
      <div
        role="dialog"
        aria-modal="true"
        aria-label={title}
        onClick={(e) => e.stopPropagation()}
        style={{ width, maxWidth: '100%' }}
        className={`absolute inset-y-0 flex flex-col border-slate-200 bg-white shadow-xl dark:border-slate-800 dark:bg-slate-900 ${
          side === 'right' ? 'right-0 border-l' : 'left-0 border-r'
        }`}
      >
        {title != null && title !== '' && (
          <div className="border-b border-slate-200 px-4 py-3 dark:border-slate-800">
            <h2 className="text-sm font-semibold">{title}</h2>
          </div>
        )}
        <div className="flex-1 overflow-auto p-4">{children}</div>
      </div>
    </div>
  );
}
