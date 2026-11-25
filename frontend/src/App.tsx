import { useEffect, useState } from 'react';
import AppRoutes from './router';
import { setApiBase } from './lib/api';
import { useAuthStore } from './stores/useAuthStore';

type Boot = 'starting' | 'ready' | 'failed';

// 根组件:等待 Wails 壳注入后端地址 → 建立认证状态 → 进路由。
// 纯浏览器开发模式(wails dev 之外)按默认端口直连。
export default function App() {
  const [boot, setBoot] = useState<Boot>('starting');
  const [bootErr, setBootErr] = useState('');
  const bootstrap = useAuthStore((s) => s.bootstrap);

  useEffect(() => {
    let cancelled = false;
    const w = window.go?.main?.App;
    // Boot 失败(典型:端口被旧实例占用)时 BackendAddr() 返回空串;此时任何 api 请求
    // 都会作为相对路径打到 Wails assetserver 上吃 404「Not Found」(backlog #18)。
    // 必须停在失败页,绝不能带着空地址进入路由。 startup 与前端加载存在竞态,
    // 空地址先小重试几次再判失败。
    const resolveAddr = async (): Promise<string> => {
      if (!w) {
        setApiBase('http://127.0.0.1:18787');
        return 'http://127.0.0.1:18787';
      }
      for (let i = 0; i < 5; i++) {
        const a = await w.BackendAddr();
        if (a !== '') {
          setApiBase(a);
          return a;
        }
        await new Promise((r) => setTimeout(r, 300));
      }
      return '';
    };
    resolveAddr()
      .then(async (addr) => {
        if (cancelled) return;
        if (addr === '') {
          setBootErr(w ? await w.BootError().catch(() => '') : '');
          setBoot('failed');
          return;
        }
        await bootstrap();
        if (cancelled) return;
        setBoot('ready');
      })
      .catch(() => {
        if (!cancelled) setBoot('failed');
      });
    return () => {
      cancelled = true;
    };
  }, [bootstrap]);

  if (boot === 'starting') {
    return <div className="flex h-full items-center justify-center text-slate-500">启动中…</div>;
  }
  if (boot === 'failed') {
    const occupied = /占用|listen/i.test(bootErr);
    return (
      <div className="flex h-full flex-col items-center justify-center gap-3 p-6 text-center">
        <p className="text-base font-medium text-red-500">后端启动失败</p>
        {bootErr && <p className="max-w-xl break-all text-xs text-slate-500 dark:text-slate-400">{bootErr}</p>}
        {occupied ? (
          <p className="text-sm text-slate-600 dark:text-slate-300">
            端口被占用:请退出旧的 CTF-PENTEST 实例(或在任务管理器结束 CTF-PENTEST.exe)后重启本应用。
          </p>
        ) : (
          <p className="text-sm text-slate-600 dark:text-slate-300">请重启应用重试;若反复失败,查看日志或重新安装。</p>
        )}
      </div>
    );
  }

  return <AppRoutes />;
}
