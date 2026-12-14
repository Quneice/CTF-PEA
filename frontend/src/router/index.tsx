import { lazy } from 'react';
import { Navigate, Route, Routes } from 'react-router-dom';
import AppLayout from '@/layouts/AppLayout';
import LoginPage from '@/pages/LoginPage';
import SetupPage from '@/pages/SetupPage';
import { useAuthStore } from '@/stores/useAuthStore';


// ---- Phase 1 既有页面:组件不变,改 lazy 分包 ----
const DashboardPage = lazy(() => import('@/pages/DashboardPage'));
const ChatPage = lazy(() => import('@/pages/ChatPage'));
const TasksPage = lazy(() => import('@/pages/TasksPage'));
const TaskDetailPage = lazy(() => import('@/pages/TaskDetailPage'));
const FindingsPage = lazy(() => import('@/pages/FindingsPage'));
const SettingsPage = lazy(() => import('@/pages/SettingsPage'));
const LlmSettingsPage = lazy(() => import('@/pages/LlmSettingsPage'));

const LogsPage = lazy(() => import('@/pages/LogsPage'));

// ---- Phase 2 已落地页面 ----
const SystemSettingsPage = lazy(() => import('@/pages/SystemSettingsPage'));
const TrafficPage = lazy(() => import('@/pages/TrafficPage'));
const RepeaterPage = lazy(() => import('@/pages/RepeaterPage'));
const HttpInterceptPage = lazy(() => import('@/pages/HttpInterceptPage'));
const FuzzerPage = lazy(() => import('@/pages/FuzzerPage'));
const InterceptApprovalsPage = lazy(() => import('@/pages/InterceptApprovalsPage'));
const FindingDetailPage = lazy(() => import('@/pages/FindingDetailPage'));
const FindingCasePage = lazy(() => import('@/pages/FindingCasePage'));
const CommandsPage = lazy(() => import('@/pages/CommandsPage'));
const LlmRecordsPage = lazy(() => import('@/pages/LlmRecordsPage'));
const SchedulesPage = lazy(() => import('@/pages/SchedulesPage'));
const AssetsPage = lazy(() => import('@/pages/AssetsPage'));
const IntelPage = lazy(() => import('@/pages/IntelPage'));
const AssetCategoriesPage = lazy(() => import('@/pages/AssetCategoriesPage'));
const AccessPathsPage = lazy(() => import('@/pages/AccessPathsPage'));
const AssetCredentialsPage = lazy(() => import('@/pages/AssetCredentialsPage'));
const AssetOpsPage = lazy(() => import('@/pages/AssetOpsPage'));
const SyncPage = lazy(() => import('@/pages/SyncPage'));
const WorkspacePage = lazy(() => import('@/pages/WorkspacePage'));
const AgentsPage = lazy(() => import('@/pages/AgentsPage'));
const AgentDetailPage = lazy(() => import('@/pages/AgentDetailPage'));
const SkillsPage = lazy(() => import('@/pages/SkillsPage'));
const ToolsPage = lazy(() => import('@/pages/ToolsPage'));
const McpPage = lazy(() => import('@/pages/McpPage'));
const NotifyPage = lazy(() => import('@/pages/NotifyPage'));
const InterceptPage = lazy(() => import('@/pages/InterceptPage'));
const InterceptAssetsPage = lazy(() => import('@/pages/InterceptAssetsPage'));
const PentestToolsPage = lazy(() => import('@/pages/PentestToolsPage'));
const PentestToolDetailPage = lazy(() => import('@/pages/PentestToolDetailPage'));
const ReconWorkbenchPage = lazy(() => import('@/pages/ReconWorkbenchPage'));
const NdayPage = lazy(() => import('@/pages/NdayPage'));

/**
 * 路由树(Phase 2 全量):
 * - /setup、/login 独立承载(setup 仅未初始化可达,login 仅已初始化可达)
 * - AppLayout 内全部页面 lazy 分包(Suspense 在 AppLayout 的 main 内)
 * - 页面路径对齐上游 webui;查询参数约定沿用上游(?id= ?key= ?task= ?tab=)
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
        {/* 功能组 */}
        <Route path="/tasks" element={<TasksPage />} />
        <Route path="/tasks/:id" element={<TaskDetailPage />} />
        <Route path="/chat" element={<ChatPage />} />
        <Route path="/assets" element={<AssetsPage />} />
        <Route path="/intel" element={<IntelPage />} />
        <Route path="/asset-categories" element={<AssetCategoriesPage />} />
        <Route path="/access-paths" element={<AccessPathsPage />} />
        <Route path="/asset-credentials" element={<AssetCredentialsPage />} />
        <Route path="/asset-ops" element={<AssetOpsPage />} />
        <Route path="/recon" element={<ReconWorkbenchPage />} />
        <Route path="/traffic" element={<TrafficPage />} />
        <Route path="/http-intercept" element={<HttpInterceptPage />} />
        <Route path="/repeater" element={<RepeaterPage />} />
        <Route path="/fuzzer" element={<FuzzerPage />} />
        <Route path="/commands" element={<CommandsPage />} />
        <Route path="/llm-records" element={<LlmRecordsPage />} />
        <Route path="/schedules" element={<SchedulesPage />} />
        <Route path="/findings" element={<FindingsPage />} />
        <Route path="/findings/detail" element={<FindingDetailPage />} />
        <Route path="/findings/case" element={<FindingCasePage />} />
        <Route path="/pentest-tools" element={<PentestToolsPage />} />
        <Route path="/pentest-tools/:toolId" element={<PentestToolDetailPage />} />
        <Route path="/nday" element={<NdayPage />} />
        <Route path="/sync" element={<SyncPage />} />
        <Route path="/workspace" element={<WorkspacePage />} />
        {/* 系统组 */}
        <Route path="/agents" element={<AgentsPage />} />
        <Route path="/agents/detail" element={<AgentDetailPage />} />
        <Route path="/mcp" element={<McpPage />} />
        <Route path="/skills" element={<SkillsPage />} />
        <Route path="/tools" element={<ToolsPage />} />
        <Route path="/notify" element={<NotifyPage />} />
        <Route path="/intercept" element={<InterceptPage />} />
        <Route path="/intercept/assets" element={<InterceptAssetsPage />} />
        <Route path="/intercept/approvals" element={<InterceptApprovalsPage />} />
        <Route path="/logs" element={<LogsPage />} />
        <Route path="/settings/llm" element={<LlmSettingsPage />} />
        {/* /settings 保留 Phase 1 基础设置页(顶部入口跳系统设置);系统设置挂 /system/settings */}
        <Route path="/settings" element={<SettingsPage />} />
        <Route path="/system/settings" element={<SystemSettingsPage />} />
        <Route path="*" element={<Navigate to="/" replace />} />
      </Route>
    </Routes>
  );
}

function FullPage({ children }: { children: React.ReactNode }) {
  return <div className="flex h-full items-center justify-center text-slate-500 dark:text-slate-400">{children}</div>;
}
