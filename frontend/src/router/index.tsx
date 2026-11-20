import { Navigate, Route, Routes } from 'react-router-dom';
import AppLayout from '@/layouts/AppLayout';
import ChatPage from '@/pages/ChatPage';
import DashboardPage from '@/pages/DashboardPage';
import FindingsPage from '@/pages/FindingsPage';
import LoginPage from '@/pages/LoginPage';
import LlmSettingsPage from '@/pages/LlmSettingsPage';
import SettingsPage from '@/pages/SettingsPage';
import TaskDetailPage from '@/pages/TaskDetailPage';
import SetupPage from '@/pages/SetupPage';
import TasksPage from '@/pages/TasksPage';
import { useAuthStore } from '@/stores/useAuthStore';

/**
 * 路由树(Phase 1):
 * - /setup、/login 独立承载(setup 仅未初始化可达,login 仅已初始化可达)
 * - 业务路由在 AppLayout 认证守卫内;Phase 2 按上游 webui 路径逐页挂接
 */
export default function AppRoutes() {
  const status = useAuthStore((s) => s.status);
  const error = useAuthStore((s) => s.error);
  const bootstrap = useAuthStore((s) => s.bootstrap);

  if (status === 'checking') {
    return <FullPage>正在检查认证状态…</FullPage>;
  }
  if (status === 'error') {
    return (
      <FullPage>
        <div className="text-center">
          <p className="text-red-500">{error ?? '后端不可用'}</p>
          <button
            type="button"
            onClick={() => void bootstrap()}
            className="mt-4 rounded-md bg-emerald-600 px-4 py-2 text-sm text-white hover:bg-emerald-500"
          >
            重试
          </button>
        </div>
      </FullPage>
    );
  }

  return (
    <Routes>
      <Route
        path="/setup"
        element={status === 'setup' ? <SetupPage /> : <Navigate to={status === 'ready' ? '/' : '/login'} replace />}
      />
      <Route
        path="/login"
        element={status === 'login' ? <LoginPage /> : <Navigate to={status === 'ready' ? '/' : '/setup'} replace />}
      />
      <Route element={<AppLayout />}>
        <Route path="/" element={<DashboardPage />} />
        <Route path="/chat" element={<ChatPage />} />
        <Route path="/tasks" element={<TasksPage />} />
        <Route path="/tasks/:id" element={<TaskDetailPage />} />
        <Route path="/findings" element={<FindingsPage />} />
        <Route path="/settings/llm" element={<LlmSettingsPage />} />
        <Route path="/settings" element={<SettingsPage />} />
        {/* Phase 2 起挂上游其余页面路径 */}
        <Route path="*" element={<Navigate to="/" replace />} />
      </Route>
    </Routes>
  );
}

function FullPage({ children }: { children: React.ReactNode }) {
  return <div className="flex h-full items-center justify-center text-slate-500 dark:text-slate-400">{children}</div>;
}
