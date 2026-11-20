import { useEffect, useState } from 'react';
import { Routes, Route } from 'react-router-dom';
import SetupPage from './pages/SetupPage';
import LoginPage from './pages/LoginPage';
import DashboardPage from './pages/DashboardPage';

type Boot = 'starting' | 'ready' | 'failed';

// 根组件:等待 Wails 壳的启动状态,再按认证状态路由。
// Task 8 起由 useAuthStore 的四态迁移替代这里的占位逻辑。
export default function App() {
  const [boot, setBoot] = useState<Boot>('starting');
  const [addr, setAddr] = useState('');
  const [authed, setAuthed] = useState(false);

  useEffect(() => {
    const w = window.go?.main?.App;
    if (!w) {
      setBoot('ready'); // 纯浏览器开发模式(wails dev 之外)
      setAddr('http://127.0.0.1:18787');
      return;
    }
    w.BackendAddr()
      .then((a) => {
        setAddr(a);
        setBoot('ready');
      })
      .catch(() => setBoot('failed'));
  }, []);

  if (boot === 'starting') {
    return <div className="flex h-full items-center justify-center text-slate-500">启动中…</div>;
  }
  if (boot === 'failed') {
    return <div className="flex h-full items-center justify-center text-red-500">后端启动失败,请重启应用</div>;
  }

  return (
    <Routes>
      <Route path="/setup" element={<SetupPage addr={addr} onDone={() => setAuthed(true)} />} />
      <Route path="/login" element={<LoginPage addr={addr} onDone={() => setAuthed(true)} />} />
      <Route path="*" element={authed ? <DashboardPage addr={addr} /> : <LoginPage addr={addr} onDone={() => setAuthed(true)} />} />
    </Routes>
  );
}
