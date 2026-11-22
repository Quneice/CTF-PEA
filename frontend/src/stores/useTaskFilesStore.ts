// stores/useTaskFilesStore.ts — 任务文件(目录树 / 最近文件 / 预览 / 下载)。
// server 契约(server/server.go 路由注册 + server/task_files.go + file_content.go):
// - GET /api/tasks/{id}/files?path=          → taskFileListing{path,entries[],total,size,truncated,missing}
// - GET /api/tasks/{id}/files/all            → 全量扫描汇总(Total/Size) + 最近 200 条 entries
// - GET /api/tasks/{id}/files/read?path=     → {path,size,binary,too_large?,content?}(writeTextFile JSON)
// - GET /api/tasks/{id}/files/preview?path=  → 图片内联;img src 无法带 Authorization 头,
//   走 server extractToken 的 ?token= 兜底(auth.go:Bearer / cookie / ?token=)
// - GET /api/tasks/{id}/files/download?path= → attachment 单文件下载(走 lib/download apiDownload)
// - GET /api/tasks/{id}/files/archive[?path=] → zip 打包(brief 记为 files/all?archive=1,
//   以 server 注册为准:整树不带 path,子目录带 ?path=;Content-Disposition 决定文件名)
import { create } from "zustand";
import { api, apiBase, ApiError, getApiToken } from "../lib/api";
import { apiDownload } from "../lib/download";
import type { WorkspaceFile } from "../lib/types";

/** 目录项(server taskFileEntry = wsEntry + symlink/intent 元数据)。 */
export interface TaskFileEntry {
  name: string;
  /** workspace 相对路径(正斜杠,''=根) */
  path: string;
  dir: boolean;
  size: number;
  /** unix 毫秒 */
  mtime: number;
  symlink: boolean;
  /** 意图目录(i{id}/)回填的元数据 */
  intentId?: number;
  intentTitle?: string;
  intentState?: string;
}

/** 全量汇总(server /files/all 的 Total/Size/truncated/missing)。 */
export interface TaskFileSummary {
  total: number;
  size: number;
  truncated: boolean;
  missing: boolean;
}

interface RawEntry {
  name?: string;
  path?: string;
  dir?: boolean;
  size?: number;
  mtime?: number;
  symlink?: boolean;
  intent_id?: number;
  intent_title?: string;
  intent_state?: string;
}

interface RawListing {
  path?: string;
  entries?: RawEntry[];
  total?: number;
  size?: number;
  truncated?: boolean;
  missing?: boolean;
}

interface RawRead {
  path?: string;
  size?: number;
  binary?: boolean;
  too_large?: boolean;
  content?: string;
}

function mapEntry(e: RawEntry): TaskFileEntry {
  return {
    name: e.name ?? "",
    path: e.path ?? "",
    dir: Boolean(e.dir),
    size: Number(e.size ?? 0),
    mtime: Number(e.mtime ?? 0),
    symlink: Boolean(e.symlink),
    intentId: e.intent_id != null && e.intent_id > 0 ? Number(e.intent_id) : undefined,
    intentTitle: e.intent_title || undefined,
    intentState: e.intent_state || undefined,
  };
}

/** read 结果复用 Phase 1 WorkspaceFile 形态(server too_large → camelCase tooLarge)。 */
function mapRead(r: RawRead): WorkspaceFile {
  return {
    path: r.path ?? "",
    size: Number(r.size ?? 0),
    binary: Boolean(r.binary),
    tooLarge: Boolean(r.too_large) || undefined,
    content: r.content,
  };
}

function filesPath(taskId: string, suffix = ""): string {
  return `/api/tasks/${encodeURIComponent(taskId)}/files${suffix}`;
}

interface TaskFilesState {
  taskId: string | null;
  /** path(''=根) → 目录项清单 */
  listings: Record<string, TaskFileEntry[]>;
  /** 已展开目录路径 */
  expanded: string[];
  /** /files/all 全量汇总(recent 模式与打包下载入口共用) */
  summary: TaskFileSummary | null;
  /** 最近文件(最多 200 条,server 截断) */
  recent: TaskFileEntry[];
  loading: boolean;
  error: string | null;
  /** readFile 结果(预览面板) */
  file: WorkspaceFile | null;
  fileLoading: boolean;
  fileError: string | null;
  /** 打包/单文件下载失败文案(apiDownload 失败不抛给调用方) */
  archiveError: string | null;

  /** 进入任务:重置并拉根目录 + 全量汇总 */
  open: (taskId: string) => Promise<void>;
  /** 重拉根目录 + 已展开目录 + 汇总 */
  refresh: () => Promise<void>;
  loadDir: (path: string) => Promise<void>;
  /** 展开(触发 loadDir)/收起(含子路径) */
  toggleDir: (path: string) => void;
  readFile: (path: string) => Promise<WorkspaceFile | null>;
  /** 图片预览 <img src>:apiBase + ?token= 编码拼接 */
  previewUrl: (path: string) => string;
  /** 单文件下载(/files/download) */
  downloadFile: (path: string) => Promise<void>;
  /** zip 打包下载(/files/archive;path 缺省=整树) */
  downloadArchive: (path?: string) => Promise<void>;
  reset: () => void;
}

export const useTaskFilesStore = create<TaskFilesState>()((set, get) => {
  const messageOf = (e: unknown): string => (e instanceof ApiError ? e.message : "加载失败");

  const loadRecent = async (): Promise<TaskFileSummary | null> => {
    const { taskId } = get();
    if (!taskId) return null;
    const r = await api<RawListing>(filesPath(taskId, "/all"));
    const summary: TaskFileSummary = {
      total: Number(r.total ?? 0),
      size: Number(r.size ?? 0),
      truncated: Boolean(r.truncated),
      missing: Boolean(r.missing),
    };
    set({ summary, recent: (r.entries ?? []).map(mapEntry) });
    return summary;
  };

  return {
    taskId: null,
    listings: {},
    expanded: [],
    summary: null,
    recent: [],
    loading: false,
    error: null,
    file: null,
    fileLoading: false,
    fileError: null,
    archiveError: null,

    open: async (taskId) => {
      set({
        taskId,
        listings: {},
        expanded: [],
        summary: null,
        recent: [],
        error: null,
        file: null,
        fileLoading: false,
        fileError: null,
        archiveError: null,
      });
      await get().refresh();
    },

    refresh: async () => {
      const { taskId, expanded } = get();
      if (!taskId) return;
      set({ loading: true, error: null });
      try {
        // 根目录缺失不算错误:任务刚建/无工作区时展示空态
        const dirs = await Promise.all(
          ["", ...expanded].map(async (p) => {
            try {
              const r = await api<RawListing>(`${filesPath(taskId)}?path=${encodeURIComponent(p)}`);
              return { path: p, listing: r as RawListing | null, failed: false };
            } catch {
              // 子目录消失(被清理/重命名)不整体报错,仅标记
              return { path: p, listing: null, failed: p !== "" };
            }
          }),
        );
        const listings: Record<string, TaskFileEntry[]> = {};
        let subdirGone = false;
        for (const d of dirs) {
          if (d.failed) subdirGone = true;
          listings[d.path] = (d.listing?.entries ?? []).map(mapEntry);
        }
        set({ listings, loading: false, error: subdirGone ? "部分子目录已不存在,已刷新其余内容" : null });
        await loadRecent();
      } catch (e) {
        set({ loading: false, error: messageOf(e) });
      }
    },

    loadDir: async (path) => {
      const { taskId } = get();
      if (!taskId) return;
      set({ loading: true, error: null });
      try {
        const r = await api<RawListing>(`${filesPath(taskId)}?path=${encodeURIComponent(path)}`);
        set((s) => ({
          listings: { ...s.listings, [path]: (r.entries ?? []).map(mapEntry) },
          loading: false,
        }));
      } catch (e) {
        set({ loading: false, error: messageOf(e) });
      }
    },

    toggleDir: (path) => {
      const { expanded } = get();
      if (expanded.includes(path)) {
        // 收起时连带收起其子目录,避免树里残留不可见展开项
        set({ expanded: expanded.filter((p) => p !== path && !p.startsWith(`${path}/`)) });
        return;
      }
      set({ expanded: [...expanded, path] });
      void get().loadDir(path);
    },

    readFile: async (path) => {
      const { taskId } = get();
      if (!taskId) return null;
      set({ fileLoading: true, fileError: null, file: null });
      try {
        const r = await api<RawRead>(`${filesPath(taskId, "/read")}?path=${encodeURIComponent(path)}`);
        const file = mapRead(r);
        set({ file, fileLoading: false });
        return file;
      } catch (e) {
        set({ fileLoading: false, fileError: messageOf(e), file: null });
        return null;
      }
    },

    previewUrl: (path) => {
      const { taskId } = get();
      const token = getApiToken();
      // 手动 encodeURIComponent 而非 URLSearchParams:后者把空格编成 '+',
      // img src 场景下 %20 兼容性更好
      const query = `path=${encodeURIComponent(path)}${token ? `&token=${encodeURIComponent(token)}` : ""}`;
      return `${apiBase()}${filesPath(taskId ?? "", "/preview")}?${query}`;
    },

    downloadFile: async (path) => {
      const { taskId } = get();
      if (!taskId) return;
      set({ archiveError: null });
      try {
        await apiDownload(`${filesPath(taskId, "/download")}?path=${encodeURIComponent(path)}`);
      } catch (e) {
        set({ archiveError: messageOf(e) });
      }
    },

    downloadArchive: async (path) => {
      const { taskId } = get();
      if (!taskId) return;
      set({ archiveError: null });
      try {
        const suffix = path ? `?path=${encodeURIComponent(path)}` : "";
        await apiDownload(`${filesPath(taskId, "/archive")}${suffix}`);
      } catch (e) {
        set({ archiveError: messageOf(e) });
      }
    },

    reset: () =>
      set({
        taskId: null,
        listings: {},
        expanded: [],
        summary: null,
        recent: [],
        loading: false,
        error: null,
        file: null,
        fileLoading: false,
        fileError: null,
        archiveError: null,
      }),
  };
});
