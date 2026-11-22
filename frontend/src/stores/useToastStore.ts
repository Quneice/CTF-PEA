import { create } from 'zustand';

// 全局轻提示:push 后 3s 自动消失;ToastHost 挂在 AppLayout 渲染。
export type ToastKind = 'info' | 'success' | 'error';

export interface ToastItem {
  id: number;
  message: string;
  kind: ToastKind;
}

interface ToastState {
  toasts: ToastItem[];
  /** 弹一条提示;kind 缺省 info;3s 后自动消失 */
  push: (message: string, kind?: ToastKind) => void;
  /** 手动移除一条(自动消失内部也走这里) */
  dismiss: (id: number) => void;
}

const TOAST_DURATION_MS = 3000;
let nextId = 1;

export const useToastStore = create<ToastState>((set) => ({
  toasts: [],

  push: (message, kind = 'info') => {
    const id = nextId++;
    set((s) => ({ toasts: [...s.toasts, { id, message, kind }] }));
    window.setTimeout(() => {
      set((s) => ({ toasts: s.toasts.filter((t) => t.id !== id) }));
    }, TOAST_DURATION_MS);
  },

  dismiss: (id) => set((s) => ({ toasts: s.toasts.filter((t) => t.id !== id) })),
}));
