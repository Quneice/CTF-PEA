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
import CaptureChip from '@/components/capture/CaptureChip';
import EgressIpChip from '@/components/egress/EgressIpChip';
import AppTabs from '@/layouts/AppTabs';
import { PENTEST_CATEGORIES } from '@/lib/pentestCatalog';
import { useAuthStore } from '@/stores/useAuthStore';
import { useUiStore } from '@/stores/useUiStore';

/** 单项专属强调色(完整类名字面量 —— Tailwind JIT 不支持运行时插值)。 */
interface Accent {
  /** 图标瓦片渐变(bg-gradient-to-br from-X-500 to-X-600) */
  tile: string;
  /** active 文字色 */
  text: string;
  /** active 背景色(低透明) */
  activeBg: string;
  /** active 瓦片阴影(带色彩透明度) */
  glow: string;
}

interface NavItem {
  to: string;
  label: string;
  icon: LucideIcon;
  /** true=仅路径完全一致时激活(叶子页);详情/子路径页挂 false 保持父级高亮 */
  end: boolean;
  accent: Accent;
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
  accent: Accent;
  items: CollapsibleItem[];
}

// 导航三层布点:核心解题入口平铺;渗透工具 14 分类收进可折叠组直达目录;系统/运维页收进「平台管理」。
// 详情页(/tasks/:id 等)不进导航,路由单独承载。
const NAV_GROUPS: NavGroup[] = [
  {
    label: '功能',
    items: [
      { to: '/', label: '仪表盘', icon: LayoutDashboard, end: true, accent: { tile: 'from-sky-500 to-sky-600', text: 'text-sky-600 dark:text-sky-400', activeBg: 'bg-sky-500/10', glow: 'shadow-sky-500/30' } },
      { to: '/chat', label: '对话', icon: MessageSquare, end: false, accent: { tile: 'from-violet-500 to-violet-600', text: 'text-violet-600 dark:text-violet-400', activeBg: 'bg-violet-500/10', glow: 'shadow-violet-500/30' } },
      { to: '/tasks', label: '任务', icon: ListChecks, end: false, accent: { tile: 'from-amber-500 to-amber-600', text: 'text-amber-600 dark:text-amber-400', activeBg: 'bg-amber-500/10', glow: 'shadow-amber-500/30' } },
      { to: '/assets', label: '资产', icon: Globe, end: true, accent: { tile: 'from-cyan-500 to-cyan-600', text: 'text-cyan-600 dark:text-cyan-400', activeBg: 'bg-cyan-500/10', glow: 'shadow-cyan-500/30' } },
      { to: '/intel', label: '情报', icon: ShieldAlert, end: true, accent: { tile: 'from-lime-500 to-lime-600', text: 'text-lime-600 dark:text-lime-400', activeBg: 'bg-lime-500/10', glow: 'shadow-lime-500/30' } },
      { to: '/recon', label: '侦察', icon: Radar, end: true, accent: { tile: 'from-emerald-500 to-emerald-600', text: 'text-emerald-600 dark:text-emerald-400', activeBg: 'bg-emerald-500/10', glow: 'shadow-emerald-500/30' } },
      { to: '/traffic', label: '流量', icon: ArrowLeftRight, end: true, accent: { tile: 'from-indigo-500 to-indigo-600', text: 'text-indigo-600 dark:text-indigo-400', activeBg: 'bg-indigo-500/10', glow: 'shadow-indigo-500/30' } },
      { to: '/http-intercept', label: 'HTTP 拦截', icon: CirclePause, end: true, accent: { tile: 'from-orange-500 to-orange-600', text: 'text-orange-600 dark:text-orange-400', activeBg: 'bg-orange-500/10', glow: 'shadow-orange-500/30' } },
      { to: '/repeater', label: '重放器', icon: Repeat, end: true, accent: { tile: 'from-fuchsia-500 to-fuchsia-600', text: 'text-fuchsia-600 dark:text-fuchsia-400', activeBg: 'bg-fuchsia-500/10', glow: 'shadow-fuchsia-500/30' } },
      { to: '/fuzzer', label: '爆破', icon: Target, end: true, accent: { tile: 'from-rose-500 to-rose-600', text: 'text-rose-600 dark:text-rose-400', activeBg: 'bg-rose-500/10', glow: 'shadow-rose-500/30' } },
      { to: '/findings', label: '漏洞发现', icon: Bug, end: false, accent: { tile: 'from-red-500 to-red-600', text: 'text-red-600 dark:text-red-400', activeBg: 'bg-red-500/10', glow: 'shadow-red-500/30' } },
      { to: '/nday', label: 'Nday 漏洞库', icon: BookOpen, end: true, accent: { tile: 'from-teal-500 to-teal-600', text: 'text-teal-600 dark:text-teal-400', activeBg: 'bg-teal-500/10', glow: 'shadow-teal-500/30' } },
      { to: '/workspace', label: '工作空间', icon: FolderOpen, end: true, accent: { tile: 'from-blue-500 to-blue-600', text: 'text-blue-600 dark:text-blue-400', activeBg: 'bg-blue-500/10', glow: 'shadow-blue-500/30' } },
    ],
  },
];

const COLLAPSIBLE_GROUPS: CollapsibleNavGroup[] = [
  {
    id: 'pentest-tools',
    label: '渗透工具',
    icon: Crosshair,
    primaryTo: '/pentest-tools',
    accent: { tile: 'from-purple-500 to-purple-600', text: 'text-purple-600 dark:text-purple-400', activeBg: 'bg-purple-500/10', glow: 'shadow-purple-500/30' },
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
    accent: { tile: 'from-slate-500 to-slate-600', text: 'text-slate-600 dark:text-slate-300', activeBg: 'bg-slate-500/10', glow: 'shadow-slate-500/30' },
    items: [
      { to: '/agents', label: 'Agents', end: false },
      { to: '/mcp', label: 'MCP', end: true },
      { to: '/skills', label: '技能', end: true },
      { to: '/tools', label: '工具', end: true },
      { to: '/asset-categories', label: '资产分类', end: true },
      { to: '/access-paths', label: '访问路径', end: true },
      { to: '/asset-credentials', label: '凭据库', end: true },
      { to: '/asset-ops', label: '权限据点', end: true },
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

  const linkClass = (isActive: boolean, accent?: Accent) =>
    `group flex items-center gap-3 rounded-md px-3 py-2 text-sm transition-colors ${
      isActive && accent
        ? `${accent.activeBg} ${accent.text} font-medium`
        : isActive
          ? 'bg-emerald-500/10 text-emerald-600 dark:text-emerald-400'
          : 'text-slate-600 hover:bg-slate-100 dark:text-slate-300 dark:hover:bg-slate-800'
    }`;

  // 图标渐变瓦片:active 时该专属色阴影发光,hover 由外层 group 触发轻微放大(2026-12-04 设计)
  const tileClass = (accent: Accent, isActive: boolean) =>
    `flex h-6 w-6 shrink-0 items-center justify-center rounded-md bg-gradient-to-br text-white transition-transform group-hover:scale-110 ${
      accent.tile
    } ${isActive ? `shadow-md ${accent.glow}` : 'shadow-sm'}`;

  const iconTile = (Icon: LucideIcon, accent: Accent, isActive: boolean) => (
    <span data-accent-tile className={tileClass(accent, isActive)}>
      <Icon className="h-3.5 w-3.5" />
    </span>
  );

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
        {group.items.map(({ to, label, icon: Icon, end, accent }) => (
          <NavLink
            key={to}
            to={to}
            end={end}
            title={label}
            onClick={onNavigate}
            className={({ isActive }) => linkClass(isActive, accent)}
          >
            {({ isActive }) => (
              <>
                {iconTile(Icon, accent, isActive)}
                {!sidebarCollapsed && <span className="truncate">{label}</span>}
              </>
            )}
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
          <NavLink to={group.primaryTo} title={group.label} onClick={onNavigate} className={linkClass(false, group.accent)}>
            {iconTile(group.icon, group.accent, false)}
          </NavLink>
        </div>
      );
    }
    return (
      <div key={group.id}>
        <div className="flex items-center gap-1 pr-1 pt-1">
          <NavLink to={group.primaryTo} title={group.label} onClick={onNavigate} className={({ isActive }) => `${linkClass(isActive, group.accent)} flex-1`}>
            {({ isActive }) => (
              <>
                {iconTile(group.icon, group.accent, isActive)}
                <span className="truncate">{group.label}</span>
              </>
            )}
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
          <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-gradient-to-br from-emerald-500 to-teal-600 text-white shadow-md shadow-emerald-500/30">
            <ShieldAlert className="h-4 w-4" />
          </span>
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
            <CaptureChip />
            <EgressIpChip />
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
