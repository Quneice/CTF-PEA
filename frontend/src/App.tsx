import { useEffect, useState } from 'react';
import AppRoutes from './router';
import { setApiBase } from './lib/api';
import { useAuthStore } from './stores/useAuthStore';

type Boot = 'starting' | 'ready' | 'failed';

// 根组件:等待 Wails 壳注入后端地址 → 建立认证状态 → 进路由。
// 纯浏览器开发模式(wails dev 之外)按默认端口直连。
export default function App() {
  const [boot, setBoot] = useState<Boot>('starting');
  const bootstrap = useAuthStore((s) => s.bootstrap);

  useEffect(() => {
    const w = window.go?.main?.App;
    const base = w ? w.BackendAddr().then((a) => setApiBase(a)) : Promise.resolve(setApiBase('http://127.0.0.1:18787'));
    base
      .then(() => bootstrap())
      .then(() => setBoot('ready'))
      .catch(() => setBoot('failed'));
  }, [bootstrap]);

  if (boot === 'starting') {
    return <div className="flex h-full items-center justify-center text-slate-500">启动中…</div>;
  }
  if (boot === 'failed') {
    return <div className="flex h-full items-center justify-center text-red-500">后端启动失败,请重启应用</div>;
  }

  return <AppRoutes />;
}
