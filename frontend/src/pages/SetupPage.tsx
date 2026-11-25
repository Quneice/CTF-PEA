import { useState } from 'react';
import { ShieldAlert } from 'lucide-react';
import { useAuthStore } from '@/stores/useAuthStore';

const MIN_PASSWORD = 8;

// 首次启动:设置管理员密码(单用户模型,用户名固定 CTF-PENTEST)。
// 提交成功由后端直接签发 token → store 转 ready,路由进主界面。
export default function SetupPage() {
  const setup = useAuthStore((s) => s.setup);
  const storeError = useAuthStore((s) => s.error);
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [localError, setLocalError] = useState<string | null>(null);

  const error = localError ?? storeError;

  const onSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    setLocalError(null);
    if (password.length < MIN_PASSWORD) {
      setLocalError(`密码长度至少 ${MIN_PASSWORD} 位`);
      return;
    }
    if (password !== confirm) {
      setLocalError('两次输入的密码不一致');
      return;
    }
    void setup(password);
  };

  return (
    <div className="flex h-full items-center justify-center bg-slate-50 dark:bg-slate-950">
      <form
        onSubmit={onSubmit}
        className="w-full max-w-sm space-y-4 rounded-xl border border-slate-200 bg-white p-6 shadow-sm dark:border-slate-800 dark:bg-slate-900"
      >
        <div className="flex items-center gap-2">
          <ShieldAlert className="h-6 w-6 text-emerald-500" />
          <h1 className="text-lg font-semibold">初始化 CTF-PENTEST</h1>
        </div>
        <p className="text-sm text-slate-500 dark:text-slate-400">首次使用,请为管理员设置密码。</p>
        <div className="space-y-1">
          <label htmlFor="setup-password" className="text-sm text-slate-600 dark:text-slate-300">
            设置密码
          </label>
          <input
            id="setup-password"
            type="password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            autoFocus
            className="w-full rounded-md border border-slate-300 bg-white px-3 py-2 text-sm outline-none focus:border-emerald-500 dark:border-slate-700 dark:bg-slate-800"
          />
        </div>
        <div className="space-y-1">
          <label htmlFor="setup-confirm" className="text-sm text-slate-600 dark:text-slate-300">
            确认密码
          </label>
          <input
            id="setup-confirm"
            type="password"
            value={confirm}
            onChange={(e) => setConfirm(e.target.value)}
            className="w-full rounded-md border border-slate-300 bg-white px-3 py-2 text-sm outline-none focus:border-emerald-500 dark:border-slate-700 dark:bg-slate-800"
          />
        </div>
        {error && <p className="text-sm text-red-500">{error}</p>}
        <button
          type="submit"
          className="w-full rounded-md bg-emerald-600 py-2 text-sm font-medium text-white hover:bg-emerald-500"
        >
          完成初始化
        </button>
      </form>
    </div>
  );
}
