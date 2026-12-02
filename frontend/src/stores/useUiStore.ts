import { create } from 'zustand';

/**
 * UI store:主题、侧边栏等全局 UI 状态。
 * 语义移植自 CTF-NET-Pentest 同名 store;主题与导航分组展开态持久化到 localStorage。
 */
type Theme = 'light' | 'dark';

/** 可折叠导航组的展开状态;key 为 CollapsibleNavGroup.id */
type NavGroupExpanded = Record<string, boolean>;

const THEME_KEY = 'ctf-pentest:theme';
const NAV_GROUPS_KEY = 'ctf-pentest:nav-groups';

/** 默认:渗透工具组展开(分类直达是高频动作),平台管理组收起(低频运维页)。 */
const DEFAULT_NAV_GROUP_EXPANDED: NavGroupExpanded = { 'pentest-tools': true, platform: false };

function loadTheme(): Theme {
  try {
    return localStorage.getItem(THEME_KEY) === 'light' ? 'light' : 'dark';
  } catch {
    return 'dark';
  }
}

function loadNavGroups(): NavGroupExpanded {
  try {
    const raw = localStorage.getItem(NAV_GROUPS_KEY);
    if (!raw) return { ...DEFAULT_NAV_GROUP_EXPANDED };
    const parsed = JSON.parse(raw) as NavGroupExpanded;
    return { ...DEFAULT_NAV_GROUP_EXPANDED, ...parsed };
  } catch {
    return { ...DEFAULT_NAV_GROUP_EXPANDED };
  }
}

function saveNavGroups(state: NavGroupExpanded) {
  try {
    localStorage.setItem(NAV_GROUPS_KEY, JSON.stringify(state));
  } catch {
    // 忽略存储异常
  }
}

interface UiState {
  theme: Theme;
  /** 侧边栏是否折叠 */
  sidebarCollapsed: boolean;
  /** 移动端抽屉是否打开 */
  mobileSidebarOpen: boolean;
  /** 可折叠导航组的展开状态 */
  navGroupExpanded: NavGroupExpanded;

  toggleTheme: () => void;
  setTheme: (theme: Theme) => void;
  toggleSidebar: () => void;
  setSidebarCollapsed: (v: boolean) => void;
  setMobileSidebarOpen: (v: boolean) => void;
  toggleNavGroup: (id: string) => void;
  /** 恢复初始状态(测试隔离用) */
  reset: () => void;
}

/** 把主题同步到 <html> 的 class,配合 Tailwind darkMode:'class' */
function applyTheme(theme: Theme) {
  const root = document.documentElement;
  if (theme === 'dark') root.classList.add('dark');
  else root.classList.remove('dark');
}

function saveTheme(theme: Theme) {
  try {
    localStorage.setItem(THEME_KEY, theme);
  } catch {
    // 忽略存储异常
  }
}

export const useUiStore = create<UiState>((set) => ({
  theme: loadTheme(),
  sidebarCollapsed: false,
  mobileSidebarOpen: false,
  navGroupExpanded: loadNavGroups(),

  toggleTheme: () =>
    set((state) => {
      const theme: Theme = state.theme === 'dark' ? 'light' : 'dark';
      applyTheme(theme);
      saveTheme(theme);
      return { theme };
    }),

  setTheme: (theme) => {
    applyTheme(theme);
    saveTheme(theme);
    set({ theme });
  },

  toggleSidebar: () => set((state) => ({ sidebarCollapsed: !state.sidebarCollapsed })),

  setSidebarCollapsed: (v) => set({ sidebarCollapsed: v }),

  setMobileSidebarOpen: (v) => set({ mobileSidebarOpen: v }),

  toggleNavGroup: (id) =>
    set((state) => {
      const navGroupExpanded = { ...state.navGroupExpanded, [id]: !(state.navGroupExpanded[id] ?? false) };
      saveNavGroups(navGroupExpanded);
      return { navGroupExpanded };
    }),

  reset: () =>
    set({
      theme: loadTheme(),
      sidebarCollapsed: false,
      mobileSidebarOpen: false,
      navGroupExpanded: loadNavGroups(),
    }),
}));
