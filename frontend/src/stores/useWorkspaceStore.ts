// stores/useWorkspaceStore.ts — 工作空间文件管理(浏览/编辑/上传/下载/删除/新建目录)。
// server 契约(server/workspace.go,已 grep 核实;路径均为工作区相对路径,正斜杠):
// - GET /api/workspace/list?path=<rel> → {path, entries:[{name,path,dir,size,mtime}]}(目录在前)
// - GET /api/workspace/read?path=<rel> → {path,size,binary,too_large?,content?}
//   (二进制/超大文件无 content,改走 download)
// - POST /api/workspace/write {path,content} → {ok,path}
// - POST /api/workspace/mkdir {path} → {ok,path}
// - DELETE /api/workspace/delete?path=<rel> → {ok}
// - POST /api/workspace/upload?path=<dir> multipart 字段 file(可多文件)→ {uploaded:n}
// - GET /api/workspace/download?path=<rel> → attachment 流(走 lib/download apiDownload)
// api() 会对非空 body 强设 JSON Content-Type,会破坏 multipart 边界 → 上传走裸 fetch
// (先例 stores/useSessionsStore.ts uploadFiles)。
import { create } from "zustand";
import { ApiError, api, apiBase, getApiToken } from "../lib/api";
import { apiDownload } from "../lib/download";
import type { WorkspaceEntry, WorkspaceFile, WorkspaceListing } from "../lib/types";

interface RawEntry {
  name?: string;
  path?: string;
  dir?: boolean;
  size?: number;
  mtime?: number;
}

function mapEntry(e: RawEntry): WorkspaceEntry {
  return {
    name: e.name ?? "",
    path: e.path ?? "",
    dir: e.dir ?? false,
    size: e.size ?? 0,
    mtime: e.mtime ?? 0,
  };
}

function errorMessage(e: unknown, fallback: string): string {
  return e instanceof ApiError ? e.message : fallback;
}

/** 面包屑:根目录固定"根目录"项,后续逐级拼接。 */
export function crumbsOf(path: string): { name: string; path: string }[] {
  const crumbs = [{ name: "根目录", path: "" }];
  let cur = "";
  for (const part of path.split("/")) {
    if (!part) continue;
    cur = cur ? `${cur}/${part}` : part;
    crumbs.push({ name: part, path: cur });
  }
  return crumbs;
}

/** 当前目录 + 名称 → 工作区相对路径。 */
function joinPath(dir: string, name: string): string {
  return dir ? `${dir}/${name}` : name;
}

/** multipart 上传(裸 fetch;FormData 不能被 api() 套 JSON 头)。 */
async function uploadFiles(dir: string, files: File[]): Promise<number> {
  const fd = new FormData();
  for (const f of files) fd.append("file", f);
  const headers: Record<string, string> = {};
  const token = getApiToken();
  if (token) headers.Authorization = `Bearer ${token}`;
  const res = await fetch(apiBase() + `/api/workspace/upload?path=${encodeURIComponent(dir)}`, {
    method: "POST",
    headers,
    body: fd,
  });
  const body = (await res.json().catch(() => null)) as { uploaded?: number; error?: string } | null;
  if (!res.ok) {
    throw new ApiError(res.status, `http_${res.status}`, body?.error ?? `上传失败(${res.status})`, null);
  }
  return body?.uploaded ?? 0;
}

interface WorkspaceState {
  /** 当前目录(服务端回传的工作区相对路径,"" = 根) */
  path: string;
  entries: WorkspaceEntry[];
  loading: boolean;
  /** 目录/写/删/传/下载类操作的错误文案 */
  error: string | null;
  /** 打开中的文件(readFile 结果;null = 编辑器收起) */
  file: WorkspaceFile | null;
  /** 编辑器 textarea 草稿 */
  content: string;
  dirty: boolean;
  saving: boolean;
  fileLoading: boolean;
  fileError: string | null;
  uploading: boolean;
  /** 进入目录(服务端回传 path 为准;失败时 entries 清空) */
  open: (path?: string) => Promise<void>;
  /** 重拉当前目录 */
  refresh: () => Promise<void>;
  /** 读文件进编辑器(content 草稿复位;二进制/过大时 content 为空) */
  readFile: (path: string) => Promise<WorkspaceFile | null>;
  closeFile: () => void;
  setContent: (content: string) => void;
  /** 保存打开中的文件 → 刷新目录 */
  saveFile: () => Promise<boolean>;
  /** 在当前目录下新建子目录 → 刷新 */
  mkdir: (name: string) => Promise<boolean>;
  /** 删除文件/目录树 → 刷新 */
  remove: (path: string) => Promise<boolean>;
  /** 上传到当前目录(返回成功条数;0 个文件不发请求;失败 -1) */
  upload: (files: File[]) => Promise<number>;
  /** attachment 流下载(apiDownload;失败落 error 不抛出) */
  download: (path: string) => Promise<void>;
  reset: () => void;
}

export const useWorkspaceStore = create<WorkspaceState>()((set, get) => {
  // 过期响应守卫:快速连点面包屑/目录时,慢的旧目录响应直接丢弃(先例 useSchedulesStore)
  let seq = 0;

  return {
    path: "",
    entries: [],
    loading: false,
    error: null,
    file: null,
    content: "",
    dirty: false,
    saving: false,
    fileLoading: false,
    fileError: null,
    uploading: false,

    open: async (path = "") => {
      const request = ++seq;
      set({ loading: true, error: null });
      try {
        const r = await api<WorkspaceListing>(`/api/workspace/list?path=${encodeURIComponent(path)}`);
        if (request !== seq) return; // 期间已进入其他目录,旧响应作废
        set({ path: r.path ?? "", entries: (r.entries ?? []).map(mapEntry), loading: false });
      } catch (e) {
        if (request !== seq) return;
        set({ loading: false, error: errorMessage(e, "目录加载失败"), entries: [] });
      }
    },

    refresh: async () => {
      await get().open(get().path);
    },

    readFile: async (path) => {
      set({ fileLoading: true, fileError: null });
      try {
        const raw = await api<{ path: string; size: number; binary: boolean; too_large?: boolean; content?: string }>(
          `/api/workspace/read?path=${encodeURIComponent(path)}`,
        );
        const file: WorkspaceFile = {
          path: raw.path ?? path,
          size: raw.size ?? 0,
          binary: raw.binary ?? false,
          tooLarge: raw.too_large,
          content: raw.content,
        };
        set({ file, content: file.content ?? "", dirty: false, fileLoading: false });
        return file;
      } catch (e) {
        set({ fileLoading: false, fileError: errorMessage(e, "文件读取失败") });
        return null;
      }
    },

    closeFile: () => set({ file: null, content: "", dirty: false, fileError: null }),

    setContent: (content) => set({ content, dirty: true }),

    saveFile: async () => {
      const { file, content } = get();
      if (!file) return false;
      set({ saving: true, error: null });
      try {
        await api<{ ok: boolean; path: string }>("/api/workspace/write", {
          method: "POST",
          body: JSON.stringify({ path: file.path, content }),
        });
        set({ dirty: false, saving: false });
        await get().refresh();
        return true;
      } catch (e) {
        set({ saving: false, error: errorMessage(e, "保存失败") });
        return false;
      }
    },

    mkdir: async (name) => {
      const trimmed = name.trim();
      if (!trimmed) return false;
      set({ error: null });
      try {
        await api<{ ok: boolean; path: string }>("/api/workspace/mkdir", {
          method: "POST",
          body: JSON.stringify({ path: joinPath(get().path, trimmed) }),
        });
        await get().refresh();
        return true;
      } catch (e) {
        set({ error: errorMessage(e, "新建目录失败") });
        return false;
      }
    },

    remove: async (path) => {
      set({ error: null });
      try {
        await api<{ ok: boolean }>(`/api/workspace/delete?path=${encodeURIComponent(path)}`, { method: "DELETE" });
        // 删的是当前打开的文件 → 收起编辑器
        if (get().file?.path === path) get().closeFile();
        await get().refresh();
        return true;
      } catch (e) {
        set({ error: errorMessage(e, "删除失败") });
        return false;
      }
    },

    upload: async (files) => {
      if (files.length === 0) return 0;
      set({ uploading: true, error: null });
      try {
        const uploaded = await uploadFiles(get().path, files);
        await get().refresh();
        set({ uploading: false });
        return uploaded;
      } catch (e) {
        set({ uploading: false, error: errorMessage(e, "上传失败") });
        return -1;
      }
    },

    download: async (path) => {
      try {
        await apiDownload(`/api/workspace/download?path=${encodeURIComponent(path)}`);
      } catch (e) {
        set({ error: errorMessage(e, "下载失败") });
      }
    },

    reset: () => {
      seq++; // 作废在途响应
      set({
        path: "",
        entries: [],
        loading: false,
        error: null,
        file: null,
        content: "",
        dirty: false,
        saving: false,
        fileLoading: false,
        fileError: null,
        uploading: false,
      });
    },
  };
});
