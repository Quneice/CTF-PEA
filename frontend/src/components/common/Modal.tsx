import { useEffect, useRef, type ReactNode } from 'react';
import { pushEscLayer } from './escStack';

interface ModalProps {
  open: boolean;
  onClose: () => void;
  title?: string;
  children: ReactNode;
  /** 卡片宽度(CSS width 值);缺省 32rem */
  width?: string;
}

/** 模态框:fixed 遮罩 + 居中白卡片;Esc / 点击遮罩关闭,点卡片内容不关。
 *  Esc 走全局层栈(escStack):堆叠弹层时一次 Esc 只关最顶层(终审 I-3)。 */
export default function Modal({ open, onClose, title, children, width }: ModalProps) {
  // onClose 走 ref:父级每次渲染传新闭包时不得改变层栈顺序(层序 = open 顺序)
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;
  useEffect(() => {
    if (!open) return;
    return pushEscLayer(() => onCloseRef.current()); // 返回值即 release(close/卸载时出栈)
  }, [open]);

  if (!open) return null;
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4" onClick={onClose}>
      <div
        role="dialog"
        aria-modal="true"
        aria-label={title}
        style={{ width: width ?? '32rem', maxWidth: '100%' }}
        className="max-h-[85vh] overflow-auto rounded-xl border border-slate-200 bg-white shadow-xl dark:border-slate-800 dark:bg-slate-900"
        onClick={(e) => e.stopPropagation()}
      >
        {title != null && title !== '' && (
          <div className="border-b border-slate-200 px-5 py-3 dark:border-slate-800">
            <h2 className="text-sm font-semibold">{title}</h2>
          </div>
        )}
        <div className="p-5">{children}</div>
      </div>
    </div>
  );
}
