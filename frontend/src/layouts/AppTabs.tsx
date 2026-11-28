import { useEffect, useMemo } from 'react';
import { X } from 'lucide-react';
import { useLocation, useNavigate } from 'react-router-dom';
import { pageTabKey, pageTabTitle } from '@/lib/pageTabs';
import { usePageTabsStore } from '@/stores/usePageTabsStore';
import { usePentestToolsStore } from '@/stores/usePentestToolsStore';

/**
 * Global page tabs (session-level).
 *
 * Every AppLayout route opens (or activates) a tab: chat, task detail,
 * pentest tools, Nday, settings, etc. Switching tabs is a normal route change;
 * tool form/running state is not kept alive.
 */
export default function AppTabs() {
  const location = useLocation();
  const navigate = useNavigate();
  const { tabs, openTab, closeTab } = usePageTabsStore();
  const tools = usePentestToolsStore((state) => state.tools);

  const toolNames = useMemo(
    () => new Map(tools.map((tool) => [tool.id, tool.name])),
    [tools],
  );
  const key = pageTabKey(location.pathname, location.search);
  const title = pageTabTitle(location.pathname, location.search, toolNames);

  useEffect(() => {
    openTab(key, title);
  }, [key, title, openTab]);

  // First render after a navigation happens before the effect adds the tab;
  // include the current page so the bar never flickers empty.
  const visibleTabs = tabs.some((tab) => tab.path === key)
    ? tabs
    : [...tabs, { path: key, title }];

  const handleClose = (path: string) => {
    const index = visibleTabs.findIndex((tab) => tab.path === path);
    closeTab(path);
    if (path !== key) return;
    const rest = visibleTabs.filter((tab) => tab.path !== path);
    const next = rest[Math.min(index, rest.length - 1)];
    navigate(next?.path ?? '/', { replace: true });
  };

  return (
    <nav
      aria-label="已打开的页面"
      className="flex h-9 shrink-0 items-center gap-0.5 overflow-x-auto border-b border-slate-200 bg-white px-2 dark:border-slate-800 dark:bg-slate-900"
    >
      {visibleTabs.map((tab) => {
        const active = tab.path === key;
        return (
          <div
            key={tab.path}
            className={`group flex shrink-0 items-center rounded-t-md border-x border-t ${
              active
                ? 'border-slate-200 bg-slate-50 dark:border-slate-700 dark:bg-slate-800'
                : 'border-transparent hover:bg-slate-50 dark:hover:bg-slate-800'
            }`}
          >
            <button
              type="button"
              aria-current={active ? 'page' : undefined}
              onClick={() => navigate(tab.path)}
              title={tab.title}
              className={`max-w-48 truncate py-1 pl-3 pr-1 text-xs ${
                active
                  ? 'font-medium text-emerald-600 dark:text-emerald-400'
                  : 'text-slate-500 hover:text-slate-700 dark:text-slate-400 dark:hover:text-slate-200'
              }`}
            >
              {tab.title}
            </button>
            <button
              type="button"
              aria-label={`关闭 ${tab.title}`}
              title="关闭标签"
              onClick={() => handleClose(tab.path)}
              className={`mr-1 rounded p-0.5 text-slate-400 hover:bg-slate-200 hover:text-slate-600 dark:hover:bg-slate-700 dark:hover:text-slate-200 ${
                active ? '' : 'opacity-0 group-hover:opacity-100'
              }`}
            >
              <X className="h-3 w-3" />
            </button>
          </div>
        );
      })}
    </nav>
  );
}
