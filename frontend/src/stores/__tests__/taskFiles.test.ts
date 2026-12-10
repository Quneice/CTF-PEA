// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { setApiBase, setApiToken } from "../../lib/api";
import { useTaskFilesStore } from "../useTaskFilesStore";

// server 契约(server/server.go 路由注册 + server/task_files.go + file_content.go):
// - GET /api/tasks/{id}/files?path=        → taskFileListing{path,entries[{name,path,dir,size,mtime,symlink,intent_id,intent_title,intent_state}],total,size,truncated,missing}
// - GET /api/tasks/{id}/files/all          → 全量扫描(Total/Size) + 最近 200 条 entries
// - GET /api/tasks/{id}/files/read?path=   → {path,size,binary,too_large?,content?}(writeTextFile)
// - GET /api/tasks/{id}/files/preview?path= → 图片内联(415=非图片);img src 需带 ?token=(server extractToken 接受 query)
// - GET /api/tasks/{id}/files/download?path= → attachment 下载(走 apiDownload blob)
// - GET /api/tasks/{id}/files/archive[?path=] → zip 打包下载(根目录默认名 task-{id}.zip)
function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}

function rawEntry(overrides: Record<string, unknown> = {}) {
  return {
    name: "report.txt",
    path: "cmd-output/report.txt",
    dir: false,
    size: 128,
    mtime: 1763712000000,
    symlink: false,
    ...overrides,
  };
}

const fetchMock = vi.fn<typeof fetch>();

const createObjectURL = vi.fn(() => "blob:mock-url");
const revokeObjectURL = vi.fn();
const clickSpy = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});

beforeEach(() => {
  setApiBase("http://127.0.0.1:18787");
  setApiToken("jwt-1");
  vi.stubGlobal("fetch", fetchMock);
  fetchMock.mockReset();
  createObjectURL.mockClear();
  revokeObjectURL.mockClear();
  clickSpy.mockClear();
  (URL as unknown as Record<string, unknown>).createObjectURL = createObjectURL;
  (URL as unknown as Record<string, unknown>).revokeObjectURL = revokeObjectURL;
  useTaskFilesStore.getState().reset();
});

afterEach(() => {
  vi.unstubAllGlobals();
});

function calls(): string[] {
  return fetchMock.mock.calls.map((c) => String(c[0]));
}

describe("useTaskFilesStore(任务文件树/预览/下载)", () => {
  it("open:根目录 /files?path= 与 /files/all 并行拉取,entries 映射 symlink/intent", async () => {
    fetchMock.mockImplementation((input: RequestInfo | URL) => {
      const url = String(input);
      if (url === "http://127.0.0.1:18787/api/tasks/9/files?path=") {
        return Promise.resolve(
          jsonResponse(200, {
            path: "",
            entries: [
              rawEntry({ name: "cmd-output", path: "cmd-output", dir: true, size: 0, intent_id: 12, intent_title: "摸后台", intent_state: "running" }),
              rawEntry({ name: "link", path: "link", symlink: true }),
            ],
            total: 2,
            size: 128,
            truncated: false,
            missing: false,
          }),
        );
      }
      if (url === "http://127.0.0.1:18787/api/tasks/9/files/all") {
        return Promise.resolve(
          jsonResponse(200, {
            path: "",
            entries: [rawEntry()],
            total: 42,
            size: 1024000,
            truncated: false,
            missing: false,
          }),
        );
      }
      return Promise.reject(new TypeError("unexpected " + url));
    });
    await useTaskFilesStore.getState().open("9");
    const s = useTaskFilesStore.getState();
    expect(s.taskId).toBe("9");
    expect(s.loading).toBe(false);
    expect(s.error).toBeNull();
    expect(s.listings[""]).toHaveLength(2);
    expect(s.listings[""][0]).toMatchObject({ dir: true, intentId: 12, intentTitle: "摸后台", intentState: "running" });
    expect(s.listings[""][1].symlink).toBe(true);
    expect(s.summary).toMatchObject({ total: 42, size: 1024000, truncated: false, missing: false });
    expect(s.recent).toHaveLength(1);
    expect(calls().sort()).toEqual([
      "http://127.0.0.1:18787/api/tasks/9/files/all",
      "http://127.0.0.1:18787/api/tasks/9/files?path=",
    ]);
  });

  it("open:任务无工作区(missing)→ summary.missing,打包下载入口禁用依据", async () => {
    fetchMock.mockImplementation((input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith("/files?path=")) return Promise.resolve(jsonResponse(200, { path: "", entries: [], missing: true }));
      return Promise.resolve(jsonResponse(200, { path: "", entries: [], missing: true }));
    });
    await useTaskFilesStore.getState().open("9");
    expect(useTaskFilesStore.getState().summary?.missing).toBe(true);
    expect(useTaskFilesStore.getState().listings[""]).toEqual([]);
  });

  it("loadDir:子目录 → GET /files?path=cmd-output 写入 listings", async () => {
    fetchMock.mockResolvedValue(jsonResponse(200, { path: "", entries: [], missing: false }));
    await useTaskFilesStore.getState().open("9");
    fetchMock.mockClear();
    fetchMock.mockResolvedValue(
      jsonResponse(200, { path: "cmd-output", entries: [rawEntry()], total: 1, size: 128, truncated: false, missing: false }),
    );
    await useTaskFilesStore.getState().loadDir("cmd-output");
    expect(calls()).toEqual(["http://127.0.0.1:18787/api/tasks/9/files?path=cmd-output"]);
    expect(useTaskFilesStore.getState().listings["cmd-output"]).toHaveLength(1);
  });

  it("toggleDir:展开触发 loadDir,收起移除自身与子路径", async () => {
    fetchMock.mockResolvedValue(jsonResponse(200, { path: "", entries: [], missing: false }));
    await useTaskFilesStore.getState().open("9");
    fetchMock.mockClear();
    fetchMock.mockResolvedValue(jsonResponse(200, { path: "cmd-output", entries: [], missing: false }));
    useTaskFilesStore.getState().toggleDir("cmd-output");
    await vi.waitFor(() => {
      expect(useTaskFilesStore.getState().expanded).toContain("cmd-output");
    });
    expect(calls()).toContain("http://127.0.0.1:18787/api/tasks/9/files?path=cmd-output");
    useTaskFilesStore.setState({ expanded: ["cmd-output", "cmd-output/nested"] });
    useTaskFilesStore.getState().toggleDir("cmd-output");
    expect(useTaskFilesStore.getState().expanded).toEqual([]);
  });

  it("refresh:根目录 + 已展开目录 + 最近文件全部重拉", async () => {
    fetchMock.mockResolvedValue(jsonResponse(200, { path: "", entries: [], missing: false }));
    await useTaskFilesStore.getState().open("9");
    useTaskFilesStore.setState({ expanded: ["cmd-output"] });
    fetchMock.mockClear();
    fetchMock.mockResolvedValue(jsonResponse(200, { path: "", entries: [], missing: false }));
    await useTaskFilesStore.getState().refresh();
    const urls = calls();
    expect(urls).toHaveLength(3);
    expect(urls.filter((u) => u.endsWith("/files/all"))).toHaveLength(1);
    expect(urls.filter((u) => u.endsWith("/files?path="))).toHaveLength(1);
    expect(urls.filter((u) => u.endsWith("/files?path=cmd-output"))).toHaveLength(1);
  });

  it("readFile:GET /files/read?path= → WorkspaceFile 映射(too_large→tooLarge)", async () => {
    fetchMock.mockResolvedValue(jsonResponse(200, { path: "", entries: [], missing: false }));
    await useTaskFilesStore.getState().open("9");
    fetchMock.mockClear();
    fetchMock.mockResolvedValue(
      jsonResponse(200, { path: "notes/report.txt", size: 11, binary: false, content: "hello world" }),
    );
    const file = await useTaskFilesStore.getState().readFile("notes/report.txt");
    expect(calls()).toEqual(["http://127.0.0.1:18787/api/tasks/9/files/read?path=notes%2Freport.txt"]);
    expect(file).toEqual({ path: "notes/report.txt", size: 11, binary: false, content: "hello world" });
    expect(useTaskFilesStore.getState().file?.content).toBe("hello world");
    expect(useTaskFilesStore.getState().fileLoading).toBe(false);

    fetchMock.mockClear();
    fetchMock.mockResolvedValue(jsonResponse(200, { path: "big.bin", size: 99, binary: true, too_large: true }));
    const big = await useTaskFilesStore.getState().readFile("big.bin");
    expect(big?.tooLarge).toBe(true);
    expect(big?.binary).toBe(true);
    expect(big?.content).toBeUndefined();
  });

  it("readFile 失败 → fileError,返回 null", async () => {
    fetchMock.mockResolvedValue(jsonResponse(200, { path: "", entries: [], missing: false }));
    await useTaskFilesStore.getState().open("9");
    fetchMock.mockClear();
    fetchMock.mockResolvedValue(jsonResponse(404, { error: "taskFiles.unavailable", code: "taskFiles.unavailable" }));
    const file = await useTaskFilesStore.getState().readFile("gone.txt");
    expect(file).toBeNull();
    expect(useTaskFilesStore.getState().fileError).toContain("taskFiles.unavailable");
  });

  it("previewUrl:apiBase + /files/preview + path 编码 + token(extractToken 接受 ?token=)", () => {
    useTaskFilesStore.setState({ taskId: "9" });
    expect(useTaskFilesStore.getState().previewUrl("shots/pic 1.png")).toBe(
      "http://127.0.0.1:18787/api/tasks/9/files/preview?path=shots%2Fpic%201.png&token=jwt-1",
    );
    setApiToken(null);
    expect(useTaskFilesStore.getState().previewUrl("a.txt")).toBe(
      "http://127.0.0.1:18787/api/tasks/9/files/preview?path=a.txt",
    );
  });

  it("downloadFile:走 apiDownload(blob + Bearer),URL /files/download?path=", async () => {
    fetchMock.mockResolvedValue(
      new Response("DATA", { status: 200, headers: { "Content-Disposition": `attachment; filename*=UTF-8''report.txt` } }),
    );
    await useTaskFilesStore.getState().open("9");
    fetchMock.mockClear();
    fetchMock.mockResolvedValue(
      new Response("DATA", { status: 200, headers: { "Content-Disposition": `attachment; filename*=UTF-8''report.txt` } }),
    );
    await useTaskFilesStore.getState().downloadFile("cmd-output/report.txt");
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe("http://127.0.0.1:18787/api/tasks/9/files/download?path=cmd-output%2Freport.txt");
    expect((init?.headers as Record<string, string>).Authorization).toBe("Bearer jwt-1");
    const anchor = clickSpy.mock.contexts[0] as unknown as HTMLAnchorElement;
    expect(anchor.download).toBe("report.txt");
    expect(revokeObjectURL).toHaveBeenCalled();
  });

  it("downloadFile 失败 → archiveError 记录(不抛出)", async () => {
    fetchMock.mockResolvedValue(jsonResponse(200, { path: "", entries: [], missing: false }));
    await useTaskFilesStore.getState().open("9");
    fetchMock.mockClear();
    fetchMock.mockResolvedValue(jsonResponse(404, { error: "taskFiles.unavailable", code: "taskFiles.unavailable" }));
    await expect(useTaskFilesStore.getState().downloadFile("gone.txt")).resolves.toBeUndefined();
    expect(useTaskFilesStore.getState().archiveError).toContain("taskFiles.unavailable");
  });

  it("downloadArchive:整树 → GET /files/archive(无 path);子目录 → ?path=cmd-output", async () => {
    fetchMock.mockResolvedValue(jsonResponse(200, { path: "", entries: [], missing: false }));
    await useTaskFilesStore.getState().open("9");
    fetchMock.mockClear();
    fetchMock.mockResolvedValue(new Response("PK", { status: 200, headers: {} }));
    await useTaskFilesStore.getState().downloadArchive();
    expect(fetchMock.mock.calls[0][0]).toBe("http://127.0.0.1:18787/api/tasks/9/files/archive");
    fetchMock.mockClear();
    fetchMock.mockResolvedValue(new Response("PK", { status: 200, headers: {} }));
    await useTaskFilesStore.getState().downloadArchive("cmd-output");
    expect(fetchMock.mock.calls[0][0]).toBe("http://127.0.0.1:18787/api/tasks/9/files/archive?path=cmd-output");
  });

  it("loadDir 失败 → error 文案", async () => {
    fetchMock.mockResolvedValue(jsonResponse(200, { path: "", entries: [], missing: false }));
    await useTaskFilesStore.getState().open("9");
    fetchMock.mockClear();
    fetchMock.mockResolvedValue(jsonResponse(400, { error: "taskFiles.invalidPath", code: "taskFiles.invalidPath" }));
    await useTaskFilesStore.getState().loadDir("..%2Fetc");
    expect(useTaskFilesStore.getState().error).toContain("taskFiles.invalidPath");
  });
});
