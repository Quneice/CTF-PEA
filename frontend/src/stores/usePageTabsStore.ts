import { create } from 'zustand';

export interface PageTab {
  /** pathname (+ query for entity pages); used for navigation and identity */
  path: string;
  title: string;
}

interface PageTabsState {
  tabs: PageTab[];
  /** Open or update a tab. Existing tabs keep their position. */
  openTab: (path: string, title: string) => void;
  closeTab: (path: string) => void;
  reset: () => void;
}

export const usePageTabsStore = create<PageTabsState>()((set) => ({
  tabs: [],
  openTab: (path, title) =>
    set((state) => {
      const index = state.tabs.findIndex((tab) => tab.path === path);
      if (index < 0) return { tabs: [...state.tabs, { path, title }] };
      if (state.tabs[index].title === title) return state;
      const tabs = state.tabs.slice();
      tabs[index] = { path, title };
      return { tabs };
    }),
  closeTab: (path) => set((state) => ({ tabs: state.tabs.filter((tab) => tab.path !== path) })),
  reset: () => set({ tabs: [] }),
}));
