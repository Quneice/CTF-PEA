import { Suspense, useEffect } from 'react';
import { NavLink, Navigate, Outlet } from 'react-router-dom';
import {
  ArrowLeftRight,
  CirclePause,
  Ban,
  Bell,
  BookOpen,
  Bot,
  Bug,
  CalendarClock,
  Crosshair,
  FolderOpen,
  Globe,
  History,
  LayoutDashboard,
  ListChecks,
  MessageSquare,
  Moon,
  PanelLeftClose,
  PanelLeftOpen,
  Plug,
  RefreshCw,
  Repeat,
  ScrollText,
  Target,
  Settings,
  ShieldAlert,
  Sparkles,
  Sun,
  Terminal,
  Wrench,
} from 'lucide-react';
import type { LucideIcon } from 'lucide-react';
import ToastHost from '@/components/common/ToastHost';
import AppTabs from '@/layouts/AppTabs';
import { useAuthStore } from '@/stores/useAuthStore';
import { useUiStore } from '@/stores/useUiStore';

interface NavItem {
  to: string;
  label: string;
  icon: LucideIcon;
  /** true=仅路径完全一致时激活(叶子页);详情/子路径页挂 false 保持父级高亮 */
  end: boolean;
}

interface NavGroup {
  label: string;
  items: NavItem[];
}

// 导航按功能/系统两组布点(路径对齐上游 webui);详情页(/tasks/:id 等)不进导航,路由单独承载。
const NAV_GROUPS: NavGroup[] = [
  {
    label: '功能',
    items: [
      { to: '/', label: '仪表盘', icon: LayoutDashboard, end: true },
      { to: '/chat', label: '对话', icon: MessageSquare, end: false },
      { to: '/tasks', label: '任务', icon: ListChecks, end: false },
      { to: '/assets', label: '资产', icon: Globe, end: true },
      { to: '/traffic', label: '流量', icon: ArrowLeftRight, end: true },
      { to: '/http-intercept', label: 'HTTP 拦截', icon: CirclePause, end: true },
      { to: '/repeater', label: '重放器', icon: Repeat, end: true },
      { to: '/fuzzer', label: '爆破', icon: Target, end: true },
      { to: '/commands', label: '命令', icon: Terminal, end: true },
      { to: '/llm-records', label: 'LLM 记录', icon: History, end: true },
      { to: '/schedules', label: '计划任务', icon: CalendarClock, end: true },
      { to: '/findings', label: '漏洞发现', icon: Bug, end: false },
      { to: '/pentest-tools', label: '渗透工具', icon: Crosshair, end: false },
      { to: '/nday', label: 'Nday 漏洞库', icon: BookOpen, end: true },
      { to: '/sync', label: '同步', icon: RefreshCw, end: true },
      { to: '/workspace', label: '工作空间', icon: FolderOpen, end: true },
    ],
  },
  {
    label: '系统',
    items: [
      { to: '/agents', label: 'Agents', icon: Bot, end: false },
      { to: '/mcp', label: 'MCP', icon: Plug, end: true },
      { to: '/skills', label: '技能', icon: Sparkles, end: true },
      { to: '/tools', label: '工具', icon: Wrench, end: true },
      { to: '/notify', label: '通知', icon: Bell, end: true },
      { to: '/intercept', label: '拦截审批', icon: Ban, end: false },
      { to: '/logs', label: '日志', icon: ScrollText, end: true },
      { to: '/settings', label: '设置', icon: Settings, end: false },
    ],
  },
];

/**
 * 应用整体布局:顶栏 + 左侧边栏 + 主区域。
 * >=1024px 侧边栏常驻可折叠(64/16);以下收起为抽屉。
 * 认证守卫:非 ready 一律重定向(setup/login 由路由单独承载)。
 * ToastHost 全局挂载;Outlet 包 Suspense 承载路由 lazy 分包。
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

  const navGroups = (onNavigate?: () => void) =>
    NAV_GROUPS.map((group) => (
      <div key={group.label}>
        {!sidebarCollapsed && (
          <p className="px-3 pb-1 pt-3 text-[11px] font-medium uppercase tracking-wider text-slate-400 dark:text-slate-500">
            {group.label}
          </p>
        )}
        <div className="space-y-1">
          {group.items.map(({ to, label, icon: Icon, end }) => (
            <NavLink
              key={to}
              to={to}
              end={end}
              title={label}
              onClick={onNavigate}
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
        </div>
      </div>
    ));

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
          {!sidebarCollapsed && <span className="truncate font-semibold">CTF-PENTEST</span>}
        </div>
        <nav className="flex-1 space-y-1 overflow-y-auto p-2">{navGroups()}</nav>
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
            <nav className="space-y-1 overflow-y-auto p-2">{navGroups(() => setMobileSidebarOpen(false))}</nav>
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
        <AppTabs />
        <main className="flex-1 overflow-auto">
          <Suspense fallback={<PageFallback />}>
            <Outlet />
          </Suspense>
        </main>
      </div>

      <ToastHost />
    </div>
  );
}

function PageFallback() {
  return <div className="flex h-full items-center justify-center text-sm text-slate-500 dark:text-slate-400">加载中…</div>;
}
