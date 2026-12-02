import { Suspense, useEffect } from 'react';
import { Link, NavLink, Navigate, Outlet, useLocation } from 'react-router-dom';
import {
  ArrowLeftRight,
  Bug,
  ChevronDown,
  ChevronRight,
  CirclePause,
  Crosshair,
  FolderOpen,
  Globe,
  LayoutDashboard,
  ListChecks,
  MessageSquare,
  Moon,
  PanelLeftClose,
  PanelLeftOpen,
  Radar,
  Repeat,
  Server,
  ShieldAlert,
  Sun,
  BookOpen,
  Target,
} from 'lucide-react';
import type { LucideIcon } from 'lucide-react';
import ToastHost from '@/components/common/ToastHost';
import AppTabs from '@/layouts/AppTabs';
import { PENTEST_CATEGORIES } from '@/lib/pentestCatalog';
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

/** 可折叠导航组的子项:无图标、缩进展示 */
interface CollapsibleItem {
  to: string;
  /** 渗透工具组子项携带目录分类 id,按 ?category= 判定激活态 */
  category?: string;
  label: string;
  end?: boolean;
}

interface CollapsibleNavGroup {
  id: string;
  label: string;
  icon: LucideIcon;
  /** 组头链接目标;侧栏图标态下整组只剩这个入口 */
  primaryTo: string;
  items: CollapsibleItem[];
}

// 导航三层布点:核心解题入口平铺;渗透工具 14 分类收进可折叠组直达目录;系统/运维页收进「平台管理」。
// 详情页(/tasks/:id 等)不进导航,路由单独承载。
const NAV_GROUPS: NavGroup[] = [
  {
    label: '功能',
    items: [
      { to: '/', label: '仪表盘', icon: LayoutDashboard, end: true },
      { to: '/chat', label: '对话', icon: MessageSquare, end: false },
      { to: '/tasks', label: '任务', icon: ListChecks, end: false },
      { to: '/assets', label: '资产', icon: Globe, end: true },
      { to: '/recon', label: '侦察', icon: Radar, end: true },
      { to: '/traffic', label: '流量', icon: ArrowLeftRight, end: true },
      { to: '/http-intercept', label: 'HTTP 拦截', icon: CirclePause, end: true },
      { to: '/repeater', label: '重放器', icon: Repeat, end: true },
      { to: '/fuzzer', label: '爆破', icon: Target, end: true },
      { to: '/findings', label: '漏洞发现', icon: Bug, end: false },
      { to: '/nday', label: 'Nday 漏洞库', icon: BookOpen, end: true },
      { to: '/workspace', label: '工作空间', icon: FolderOpen, end: true },
    ],
  },
];

const COLLAPSIBLE_GROUPS: CollapsibleNavGroup[] = [
  {
    id: 'pentest-tools',
    label: '渗透工具',
    icon: Crosshair,
    primaryTo: '/pentest-tools',
    items: PENTEST_CATEGORIES.map((category) => ({
      to: `/pentest-tools?category=${category.id}`,
      category: category.id,
      label: category.name,
    })),
  },
  {
    id: 'platform',
    label: '平台管理',
    icon: Server,
    primaryTo: '/agents',
    items: [
      { to: '/agents', label: 'Agents', end: false },
      { to: '/mcp', label: 'MCP', end: true },
      { to: '/skills', label: '技能', end: true },
      { to: '/tools', label: '工具', end: true },
      { to: '/notify', label: '通知', end: true },
      { to: '/intercept', label: '拦截审批', end: false },
      { to: '/logs', label: '日志', end: true },
      { to: '/settings', label: '设置', end: false },
      { to: '/commands', label: '命令', end: true },
      { to: '/llm-records', label: 'LLM 记录', end: true },
      { to: '/sync', label: '同步', end: true },
      { to: '/schedules', label: '计划任务', end: true },
    ],
  },
];

/**
 * 应用整体布局:顶栏 + 左侧边栏 + 主区域。
 * >=1024px 侧边栏常驻可折叠(64/16);以下收起为抽屉。
 * 可折叠组:展开态组头为「链接 + 展开/收起按钮」,图标态整组收敛为组头直达链接。
 * 认证守卫:非 ready 一律重定向(setup/login 由路由单独承载)。
 * ToastHost 全局挂载;Outlet 包 Suspense 承载路由 lazy 分包。
 */
export default function AppLayout() {
  const {
    theme,
    sidebarCollapsed,
    mobileSidebarOpen,
    navGroupExpanded,
    toggleTheme,
    toggleSidebar,
    toggleNavGroup,
    setMobileSidebarOpen,
  } = useUiStore();
  const status = useAuthStore((s) => s.status);
  const logout = useAuthStore((s) => s.logout);
  const location = useLocation();
  const activeCategory = new URLSearchParams(location.search).get('category');

  useEffect(() => {
    const root = document.documentElement;
    if (theme === 'dark') root.classList.add('dark');
    else root.classList.remove('dark');
  }, [theme]);

  if (status !== 'ready') {
    // 业务路由只对已登录开放;守卫按当前态分流。
    return <Navigate to={status === 'setup' ? '/setup' : '/login'} replace />;
  }

  const linkClass = (isActive: boolean) =>
    `flex items-center gap-3 rounded-md px-3 py-2 text-sm ${
      isActive
        ? 'bg-emerald-500/10 text-emerald-600 dark:text-emerald-400'
        : 'text-slate-600 hover:bg-slate-100 dark:text-slate-300 dark:hover:bg-slate-800'
    }`;

  const subLinkClass = (isActive: boolean) =>
    `block truncate rounded-md px-2 py-1.5 text-[13px] ${
      isActive
        ? 'bg-emerald-500/10 font-medium text-emerald-600 dark:text-emerald-400'
        : 'text-slate-600 hover:bg-slate-100 dark:text-slate-300 dark:hover:bg-slate-800'
    }`;

  const renderFlatGroup = (group: NavGroup, onNavigate?: () => void) => (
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
            className={({ isActive }) => linkClass(isActive)}
          >
            <Icon className="h-4 w-4 shrink-0" />
            {!sidebarCollapsed && <span className="truncate">{label}</span>}
          </NavLink>
        ))}
      </div>
    </div>
  );

  const renderCollapsibleGroup = (group: CollapsibleNavGroup, onNavigate?: () => void) => {
    const expanded = navGroupExpanded[group.id] ?? false;
    // 图标态不渲染子项与按钮,整组收敛为组头直达链接。
    if (sidebarCollapsed) {
      return (
        <div key={group.id}>
          <NavLink to={group.primaryTo} title={group.label} onClick={onNavigate} className={linkClass(false)}>
            <group.icon className="h-4 w-4 shrink-0" />
          </NavLink>
        </div>
      );
    }
    return (
      <div key={group.id}>
        <div className="flex items-center gap-1 pr-1 pt-1">
          <NavLink to={group.primaryTo} title={group.label} onClick={onNavigate} className={({ isActive }) => `${linkClass(isActive)} flex-1`}>
            <group.icon className="h-4 w-4 shrink-0" />
            <span className="truncate">{group.label}</span>
          </NavLink>
          <button
            type="button"
            aria-expanded={expanded}
            aria-label={expanded ? `收起${group.label}` : `展开${group.label}`}
            onClick={() => toggleNavGroup(group.id)}
            className="rounded-md p-1.5 text-slate-400 hover:bg-slate-100 dark:text-slate-500 dark:hover:bg-slate-800"
          >
            {expanded ? <ChevronDown className="h-4 w-4" /> : <ChevronRight className="h-4 w-4" />}
          </button>
        </div>
        {expanded && (
          <div className="ml-7 mt-1 space-y-0.5 border-l border-slate-200 pl-2 dark:border-slate-800">
            {group.items.map((item) => {
              const isActive = item.category
                ? location.pathname === group.primaryTo && activeCategory === item.category
                : item.end
                  ? location.pathname === item.to
                  : location.pathname.startsWith(item.to);
              return (
                <Link
                  key={item.to}
                  to={item.to}
                  title={item.label}
                  onClick={onNavigate}
                  className={subLinkClass(isActive)}
                >
                  {item.label}
                </Link>
              );
            })}
          </div>
        )}
      </div>
    );
  };

  const navGroups = (onNavigate?: () => void) => (
    <>
      {NAV_GROUPS.map((group) => renderFlatGroup(group, onNavigate))}
      {!sidebarCollapsed && (
        <p className="px-3 pb-1 pt-3 text-[11px] font-medium uppercase tracking-wider text-slate-400 dark:text-slate-500">
          渗透
        </p>
      )}
      {COLLAPSIBLE_GROUPS.map((group) => renderCollapsibleGroup(group, onNavigate))}
    </>
  );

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
