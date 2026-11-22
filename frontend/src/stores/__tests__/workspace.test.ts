// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { setApiBase, setApiToken } from "../../lib/api";
import { crumbsOf, useWorkspaceStore } from "../useWorkspaceStore";

// server 契约(server/workspace.go,已 grep 核实;路径均为工作区相对路径,正斜杠):
// - GET /api/workspace/list?path=<rel> → {path, entries:[{name,path,dir,size,mtime}]}(目录在前)
// - GET /api/workspace/read?path=<rel> → {path,size,binary,too_large?,content?}(二进制/超大无 content)
// - POST /api/workspace/write {path,content} → {ok,path}
// - POST /api/workspace/mkdir {path} → {ok,path}
// - DELETE /api/workspace/delete?path=<rel> → {ok}
// - POST /api/workspace/upload?path=<dir> multipart 字段 file → {uploaded:n}(裸 fetch,非 JSON 头)
// - GET /api/workspace/download?path=<rel> → attachment 流(走 lib/download apiDownload → blob)

function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}

const fetchMock = vi.fn<typeof fetch>();

const createObjectURL = vi.fn(() => "blob:mock-url");
const revokeObjectURL = vi.fn();
const clickSpy = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});

const BASE = "http://127.0.0.1:18787";

const ROOT_LISTING = {
  path: "",
  entries: [
    { name: "skills", path: "skills", dir: true, size: 0, mtime: 1700000000000 },
    { name: "tasks", path: "tasks", dir: true, size: 0, mtime: 1700000000000 },
    { name: "notes.md", path: "notes.md", dir: false, size: 2048, mtime: 1700000001000 },
  ],
};

function resetStore() {
  useWorkspaceStore.setState({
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
}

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
  resetStore();
});

afterEach(() => {
  vi.unstubAllGlobals();
});

/** 默认路由:GET list 回根目录清单,write/mkdir/delete 回 ok。 */
function mockHappyRoutes(listBody: unknown = ROOT_LISTING) {
  fetchMock.mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (url.includes("/api/workspace/list")) return jsonResponse(200, listBody);
    if (url.includes("/api/workspace/write") || url.includes("/api/workspace/mkdir")) {
      const body = JSON.parse(String(init?.body ?? "{}")) as { path?: string };
      return jsonResponse(200, { ok: true, path: body.path ?? "" });
    }
    if (url.includes("/api/workspace/delete")) return jsonResponse(200, { ok: true });
    if (url.includes("/api/workspace/upload")) return jsonResponse(200, { uploaded: 2 });
    return jsonResponse(404, { error: "no route" });
  });
}

describe("open(目录浏览)", () => {
  it("根目录:GET list?path=(空)并落 entries/服务端回传 path", async () => {
    mockHappyRoutes();
    await useWorkspaceStore.getState().open();
    expect(fetchMock.mock.calls[0][0]).toBe(`${BASE}/api/workspace/list?path=`);
    const s = useWorkspaceStore.getState();
    expect(s.path).toBe("");
    expect(s.entries).toHaveLength(3);
    expect(s.entries[0]).toMatchObject({ name: "skills", path: "skills", dir: true });
    expect(s.loading).toBe(false);
    expect(s.error).toBeNull();
  });

  it("子目录:路径参数 encodeURIComponent", async () => {
    mockHappyRoutes({ path: "sessions/2026 logs", entries: [] });
    await useWorkspaceStore.getState().open("sessions/2026 logs");
    expect(fetchMock.mock.calls[0][0]).toBe(`${BASE}/api/workspace/list?path=${encodeURIComponent("sessions/2026 logs")}`);
    expect(useWorkspaceStore.getState().path).toBe("sessions/2026 logs");
  });

  it("失败 → error,entries 清空", async () => {
    fetchMock.mockImplementation(async () => jsonResponse(404, { error: "路径不存在" }));
    await useWorkspaceStore.getState().open("missing");
    expect(useWorkspaceStore.getState().error).toBe("路径不存在");
    expect(useWorkspaceStore.getState().loading).toBe(false);
  });

  it("慢的旧目录响应被丢弃(过期响应守卫:先切目录再回旧包)", async () => {
    let resolveSlow!: (v: Response) => void;
    const slow = new Promise<Response>((resolve) => (resolveSlow = resolve));
    fetchMock.mockImplementation(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("skills")) return slow; // skills 目录响应挂起
      return jsonResponse(200, { path: "tasks", entries: [{ name: "7", path: "tasks/7", dir: true, size: 0, mtime: 1 }] });
    });
    const first = useWorkspaceStore.getState().open("skills"); // 慢
    await useWorkspaceStore.getState().open("tasks"); // 快,先落地
    resolveSlow(
      jsonResponse(200, {
        path: "skills",
        entries: [{ name: "web.md", path: "skills/web.md", dir: false, size: 10, mtime: 2 }],
      }),
    );
    await first;
    const s = useWorkspaceStore.getState();
    expect(s.path).toBe("tasks"); // 旧目录(skills)被丢弃,未覆盖新目录
    expect(s.entries.map((e) => e.name)).toEqual(["7"]);
    expect(s.loading).toBe(false);
  });
});

describe("readFile(文本读取)", () => {
  it("GET read?path=;content 映射 + dirty 复位", async () => {
    fetchMock.mockImplementation(async () =>
      jsonResponse(200, { path: "notes.md", size: 2048, binary: false, content: "# 笔记" }),
    );
    const file = await useWorkspaceStore.getState().readFile("notes.md");
    expect(fetchMock.mock.calls[0][0]).toBe(`${BASE}/api/workspace/read?path=${encodeURIComponent("notes.md")}`);
    expect(file).toMatchObject({ path: "notes.md", size: 2048, binary: false, content: "# 笔记" });
    const s = useWorkspaceStore.getState();
    expect(s.file?.path).toBe("notes.md");
    expect(s.content).toBe("# 笔记");
    expect(s.dirty).toBe(false);
    expect(s.fileLoading).toBe(false);
  });

  it("too_large / binary 无 content 的响应映射", async () => {
    fetchMock.mockImplementation(async () => jsonResponse(200, { path: "dump.bin", size: 999999, binary: true, too_large: true }));
    const file = await useWorkspaceStore.getState().readFile("dump.bin");
    expect(file).toMatchObject({ path: "dump.bin", binary: true, tooLarge: true });
    expect(file?.content).toBeUndefined();
  });

  it("失败 → fileError 且返回 null", async () => {
    fetchMock.mockImplementation(async () => jsonResponse(400, { error: "是目录，不能作为文件读取" }));
    const file = await useWorkspaceStore.getState().readFile("skills");
    expect(file).toBeNull();
    expect(useWorkspaceStore.getState().fileError).toBe("是目录，不能作为文件读取");
    expect(useWorkspaceStore.getState().fileLoading).toBe(false);
  });
});

describe("saveFile(textarea 保存)", () => {
  it("POST write body {path,content} 并刷新目录", async () => {
    mockHappyRoutes();
    fetchMock.mockImplementationOnce(async () => jsonResponse(200, { path: "notes.md", size: 5, binary: false }));
    useWorkspaceStore.setState({
      file: { path: "notes.md", size: 5, binary: false },
      content: "新内容",
      path: "",
    });
    const ok = await useWorkspaceStore.getState().saveFile();
    expect(ok).toBe(true);
    const writeCall = fetchMock.mock.calls.find((c) => String(c[0]).includes("/api/workspace/write"));
    expect(writeCall?.[0]).toBe(`${BASE}/api/workspace/write`);
    expect(writeCall?.[1]?.method).toBe("POST");
    expect(writeCall?.[1]?.body).toBe(JSON.stringify({ path: "notes.md", content: "新内容" }));
    const s = useWorkspaceStore.getState();
    expect(s.dirty).toBe(false);
    expect(s.saving).toBe(false);
    // 保存后重拉目录
    expect(fetchMock.mock.calls.some((c) => String(c[0]).includes("/api/workspace/list"))).toBe(true);
  });

  it("无打开文件 → 不发请求", async () => {
    mockHappyRoutes();
    const ok = await useWorkspaceStore.getState().saveFile();
    expect(ok).toBe(false);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("失败 → error 且 saving 复位", async () => {
    fetchMock.mockImplementation(async () => jsonResponse(500, { error: "write error" }));
    useWorkspaceStore.setState({ file: { path: "a.txt", size: 1, binary: false }, content: "x" });
    const ok = await useWorkspaceStore.getState().saveFile();
    expect(ok).toBe(false);
    expect(useWorkspaceStore.getState().error).toBe("write error");
    expect(useWorkspaceStore.getState().saving).toBe(false);
  });
});

describe("mkdir / remove", () => {
  it("根目录新建:POST mkdir body {path:'新目录'}", async () => {
    mockHappyRoutes();
    const ok = await useWorkspaceStore.getState().mkdir("新目录");
    expect(ok).toBe(true);
    const call = fetchMock.mock.calls.find((c) => String(c[0]).includes("/api/workspace/mkdir"));
    expect(call?.[1]?.body).toBe(JSON.stringify({ path: "新目录" }));
    expect(fetchMock.mock.calls.some((c) => String(c[0]).includes("/api/workspace/list"))).toBe(true);
  });

  it("子目录新建:相对当前目录拼路径", async () => {
    mockHappyRoutes();
    useWorkspaceStore.setState({ path: "tasks/7" });
    await useWorkspaceStore.getState().mkdir("截图");
    const call = fetchMock.mock.calls.find((c) => String(c[0]).includes("/api/workspace/mkdir"));
    expect(call?.[1]?.body).toBe(JSON.stringify({ path: "tasks/7/截图" }));
  });

  it("空名不发请求", async () => {
    mockHappyRoutes();
    const ok = await useWorkspaceStore.getState().mkdir("   ");
    expect(ok).toBe(false);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("remove:DELETE delete?path=(编码)", async () => {
    mockHappyRoutes();
    const ok = await useWorkspaceStore.getState().remove("tasks/7/截图");
    expect(ok).toBe(true);
    const call = fetchMock.mock.calls.find((c) => String(c[0]).includes("/api/workspace/delete"));
    expect(call?.[0]).toBe(`${BASE}/api/workspace/delete?path=${encodeURIComponent("tasks/7/截图")}`);
    expect(call?.[1]?.method).toBe("DELETE");
    expect(fetchMock.mock.calls.some((c) => String(c[0]).includes("/api/workspace/list"))).toBe(true);
  });

  it("remove 失败 → error", async () => {
    fetchMock.mockImplementation(async () => jsonResponse(400, { error: "不能删除工作区根目录" }));
    const ok = await useWorkspaceStore.getState().remove("");
    expect(ok).toBe(false);
    expect(useWorkspaceStore.getState().error).toBe("不能删除工作区根目录");
  });
});

describe("upload(multipart FormData)", () => {
  it("POST upload?path=<dir>,FormData 多 file 字段,非 JSON Content-Type", async () => {
    mockHappyRoutes();
    useWorkspaceStore.setState({ path: "skills" });
    const files = [
      new File(["a"], "a.txt", { type: "text/plain" }),
      new File(["bb"], "b.log", { type: "text/plain" }),
    ];
    const uploaded = await useWorkspaceStore.getState().upload(files);
    expect(uploaded).toBe(2);
    const call = fetchMock.mock.calls.find((c) => String(c[0]).includes("/api/workspace/upload"));
    expect(call?.[0]).toBe(`${BASE}/api/workspace/upload?path=${encodeURIComponent("skills")}`);
    expect(call?.[1]?.method).toBe("POST");
    const fd = call?.[1]?.body as FormData;
    expect(fd).toBeInstanceOf(FormData);
    expect(fd.getAll("file")).toHaveLength(2);
    const headers = call?.[1]?.headers as Record<string, string>;
    expect(headers["Content-Type"]).toBeUndefined();
    expect(headers.Authorization).toBe("Bearer jwt-1");
    // 上传后刷新目录
    expect(fetchMock.mock.calls.some((c) => String(c[0]).includes("/api/workspace/list"))).toBe(true);
  });

  it("空文件列表不发请求", async () => {
    mockHappyRoutes();
    const uploaded = await useWorkspaceStore.getState().upload([]);
    expect(uploaded).toBe(0);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("失败 → error 且返回 -1", async () => {
    fetchMock.mockImplementation(async () => jsonResponse(400, { error: "目标目录不存在" }));
    const uploaded = await useWorkspaceStore.getState().upload([new File(["x"], "x.txt")]);
    expect(uploaded).toBe(-1);
    expect(useWorkspaceStore.getState().error).toBe("目标目录不存在");
    expect(useWorkspaceStore.getState().uploading).toBe(false);
  });
});

describe("download(blob 流)", () => {
  it("GET download?path= → blob → a[download] 点击", async () => {
    fetchMock.mockImplementation(async () =>
      new Response("PKG", {
        status: 200,
        headers: { "Content-Disposition": `attachment; filename*=UTF-8''report.zip` },
      }),
    );
    await useWorkspaceStore.getState().download("tasks/7/report.zip");
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe(`${BASE}/api/workspace/download?path=${encodeURIComponent("tasks/7/report.zip")}`);
    expect((init?.headers as Record<string, string>).Authorization).toBe("Bearer jwt-1");
    const anchor = clickSpy.mock.contexts[0] as unknown as HTMLAnchorElement;
    expect(anchor.download).toBe("report.zip");
    expect(revokeObjectURL).toHaveBeenCalled();
  });

  it("下载失败 → error(不抛出)", async () => {
    fetchMock.mockImplementation(async () => jsonResponse(404, { error: "文件不存在" }));
    await expect(useWorkspaceStore.getState().download("missing.zip")).resolves.toBeUndefined();
    expect(useWorkspaceStore.getState().error).toBe("文件不存在");
  });
});

describe("crumbsOf(面包屑派生)", () => {
  it("根目录/多级路径", () => {
    expect(crumbsOf("")).toEqual([{ name: "根目录", path: "" }]);
    expect(crumbsOf("a/b/c")).toEqual([
      { name: "根目录", path: "" },
      { name: "a", path: "a" },
      { name: "b", path: "a/b" },
      { name: "c", path: "a/b/c" },
    ]);
  });
});

describe("setContent / closeFile / reset", () => {
  it("编辑置 dirty;关闭清空;reset 复位", async () => {
    mockHappyRoutes();
    useWorkspaceStore.setState({ file: { path: "notes.md", size: 5, binary: false }, content: "# 笔记" });
    useWorkspaceStore.getState().setContent("改");
    expect(useWorkspaceStore.getState().dirty).toBe(true);
    useWorkspaceStore.getState().closeFile();
    expect(useWorkspaceStore.getState().file).toBeNull();
    useWorkspaceStore.setState({ path: "tasks", entries: ROOT_LISTING.entries });
    useWorkspaceStore.getState().reset();
    const s = useWorkspaceStore.getState();
    expect(s.path).toBe("");
    expect(s.entries).toEqual([]);
    expect(s.file).toBeNull();
    expect(s.dirty).toBe(false);
  });
});
