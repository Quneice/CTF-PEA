import { useState } from 'react';
import { ShieldAlert } from 'lucide-react';
import { useAuthStore } from '@/stores/useAuthStore';

// 登录页:单用户模型,用户名固定 CTF-PENTEST,只采集管理员密码。
export default function LoginPage() {
  const login = useAuthStore((s) => s.login);
  const error = useAuthStore((s) => s.error);
  const [password, setPassword] = useState('');

  const onSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    void login('CTF-PENTEST', password);
  };

  return (
    <div className="flex h-full items-center justify-center bg-slate-50 dark:bg-slate-950">
      <form
        onSubmit={onSubmit}
        className="w-full max-w-sm space-y-4 rounded-xl border border-slate-200 bg-white p-6 shadow-sm dark:border-slate-800 dark:bg-slate-900"
      >
        <div className="flex items-center gap-2">
          <ShieldAlert className="h-6 w-6 text-emerald-500" />
          <h1 className="text-lg font-semibold">登录 CTF-PENTEST</h1>
        </div>
        <div className="space-y-1">
          <label htmlFor="login-password" className="text-sm text-slate-600 dark:text-slate-300">
            管理员密码
          </label>
          <input
            id="login-password"
            type="password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            autoFocus
            className="w-full rounded-md border border-slate-300 bg-white px-3 py-2 text-sm outline-none focus:border-emerald-500 dark:border-slate-700 dark:bg-slate-800"
          />
        </div>
        {error && <p className="text-sm text-red-500">{error}</p>}
        <button
          type="submit"
          className="w-full rounded-md bg-emerald-600 py-2 text-sm font-medium text-white hover:bg-emerald-500"
        >
          登录
        </button>
      </form>
    </div>
  );
}
