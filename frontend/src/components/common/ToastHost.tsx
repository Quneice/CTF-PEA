import { useToastStore, type ToastKind } from '@/stores/useToastStore';

const KIND_CLASS: Record<ToastKind, string> = {
  info: 'border-slate-300 bg-white text-slate-700 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200',
  success:
    'border-emerald-500/40 bg-emerald-50 text-emerald-700 dark:border-emerald-500/40 dark:bg-emerald-500/10 dark:text-emerald-400',
  error:
    'border-red-500/40 bg-red-50 text-red-700 dark:border-red-500/40 dark:bg-red-500/10 dark:text-red-400',
};

/** 全局轻提示宿主:挂载在 AppLayout;消息由 useToastStore.push 产生,3s 自动消失。 */
export default function ToastHost() {
  const toasts = useToastStore((s) => s.toasts);
  if (toasts.length === 0) return null;
  return (
    <div className="fixed right-4 top-14 z-[100] flex w-80 flex-col gap-2">
      {toasts.map((t) => (
        <div
          key={t.id}
          data-kind={t.kind}
          className={`rounded-lg border px-4 py-2 text-sm shadow-lg ${KIND_CLASS[t.kind]}`}
        >
          {t.message}
        </div>
      ))}
    </div>
  );
}
