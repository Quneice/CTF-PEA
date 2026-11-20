import { useEffect } from 'react';
import { NavLink, Navigate, Outlet } from 'react-router-dom';
import { Bug, LayoutDashboard, ListChecks, MessageSquare, Moon, PanelLeftClose, PanelLeftOpen, Settings, ShieldAlert, Sun } from 'lucide-react';
import { useAuthStore } from '@/stores/useAuthStore';
import { useUiStore } from '@/stores/useUiStore';

// Phase 1 骨架:顶栏 + 左侧边栏 + Outlet。
// 导航项按上游 webui 页面路径布点,Phase 2 逐页挂接。
const NAV_ITEMS = [
  { to: '/', label: '仪表盘', icon: LayoutDashboard, end: true },
  { to: '/chat', label: '对话', icon: MessageSquare, end: false },
  { to: '/tasks', label: '任务', icon: ListChecks, end: false },
  { to: '/findings', label: '漏洞发现', icon: Bug, end: false },
  { to: '/settings/llm', label: 'LLM 配置', icon: Settings, end: false },
] as const;

/**
 * 应用整体布局:顶栏 + 左侧边栏 + 主区域。
 * >=1024px 侧边栏常驻可折叠(64/16);以下收起为抽屉。
 * 认证守卫:非 ready 一律重定向(setup/login 由路由单独承载)。
 */
export default function AppLayout() {
  const { theme, sidebarCollapsed, mobileSidebarOpen, toggleTheme, toggleSidebar, setMobileSidebarOpen } =
    useUiStore();
  const status = useAuthStore((s) => s.status);
  const logout = useAuthStore((s) => s.logout);

  useEffect(() => {
    const root = document.documentElement;
    if (theme === 'dark') root.classList.add('dark');
    else root.classList.remove('dark');
  }, [theme]);

  if (status !== 'ready') {
    // 业务路由只对已登录开放;守卫按当前态分流。
    return <Navigate to={status === 'setup' ? '/setup' : '/login'} replace />;
  }

  return (
    <div className="flex h-screen w-full overflow-hidden bg-slate-50 text-slate-900 dark:bg-slate-950 dark:text-slate-100">
      {/* 桌面端侧边栏 */}
      <aside
        className={`hidden shrink-0 flex-col border-r border-slate-200 bg-white transition-all duration-200 dark:border-slate-800 dark:bg-slate-900 lg:flex ${
          sidebarCollapsed ? 'w-16' : 'w-60'
        }`}
      >
        <div className="flex h-12 items-center gap-2 border-b border-slate-200 px-3 dark:border-slate-800">
          <ShieldAlert className="h-5 w-5 shrink-0 text-emerald-500" />
          {!sidebarCollapsed && <span className="truncate font-semibold">ARTEX Desktop</span>}
        </div>
        <nav className="flex-1 space-y-1 p-2">
          {NAV_ITEMS.map(({ to, label, icon: Icon, end }) => (
            <NavLink
              key={to}
              to={to}
              end={end}
              title={label}
              className={({ isActive }) =>
                `flex items-center gap-3 rounded-md px-3 py-2 text-sm ${
                  isActive
                    ? 'bg-emerald-500/10 text-emerald-600 dark:text-emerald-400'
                    : 'text-slate-600 hover:bg-slate-100 dark:text-slate-300 dark:hover:bg-slate-800'
                }`
              }
            >
              <Icon className="h-4 w-4 shrink-0" />
              {!sidebarCollapsed && <span className="truncate">{label}</span>}
            </NavLink>
          ))}
        </nav>
        <button
          type="button"
          onClick={toggleSidebar}
          className="flex items-center gap-3 border-t border-slate-200 px-3 py-2 text-sm text-slate-500 hover:bg-slate-100 dark:border-slate-800 dark:text-slate-400 dark:hover:bg-slate-800"
        >
          {sidebarCollapsed ? <PanelLeftOpen className="h-4 w-4" /> : <PanelLeftClose className="h-4 w-4" />}
          {!sidebarCollapsed && <span>收起侧栏</span>}
        </button>
      </aside>

      {/* 移动端抽屉 */}
      {mobileSidebarOpen && (
        <div className="fixed inset-0 z-40 lg:hidden">
          <div className="absolute inset-0 bg-black/50" onClick={() => setMobileSidebarOpen(false)} />
          <div className="absolute left-0 top-0 h-full w-72 bg-white shadow-xl dark:bg-slate-900">
            <nav className="space-y-1 p-2">
              {NAV_ITEMS.map(({ to, label, icon: Icon, end }) => (
                <NavLink
                  key={to}
                  to={to}
                  end={end}
                  onClick={() => setMobileSidebarOpen(false)}
                  className="flex items-center gap-3 rounded-md px-3 py-2 text-sm text-slate-600 dark:text-slate-300"
                >
                  <Icon className="h-4 w-4" />
                  {label}
                </NavLink>
              ))}
            </nav>
          </div>
        </div>
      )}

      {/* 右侧:顶栏 + 主区域 */}
      <div className="flex min-w-0 flex-1 flex-col">
        <header className="flex h-12 shrink-0 items-center justify-between border-b border-slate-200 bg-white px-4 dark:border-slate-800 dark:bg-slate-900">
          <button
            type="button"
            onClick={() => setMobileSidebarOpen(true)}
            className="text-slate-500 lg:hidden"
            aria-label="打开导航"
          >
            <PanelLeftOpen className="h-5 w-5" />
          </button>
          <span className="hidden lg:block" />
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={toggleTheme}
              className="rounded-md p-2 text-slate-500 hover:bg-slate-100 dark:text-slate-400 dark:hover:bg-slate-800"
              aria-label="切换主题"
            >
              {theme === 'dark' ? <Sun className="h-4 w-4" /> : <Moon className="h-4 w-4" />}
            </button>
            <button
              type="button"
              onClick={logout}
              className="rounded-md px-2 py-1 text-sm text-slate-500 hover:bg-slate-100 dark:text-slate-400 dark:hover:bg-slate-800"
            >
              退出登录
            </button>
          </div>
        </header>
        <main className="flex-1 overflow-auto">
          <Outlet />
        </main>
      </div>
    </div>
  );
}
