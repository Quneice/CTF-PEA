// skills store 测试 — 技能文件管理域。
// server 契约已逐一 grep 核实(server/server.go 路由注册 + server/server_mgmt.go):
// - GET    /api/skills → {skills:[{name,description?,license?,compatibility?,mcps?,phases?,files,calls,tasks,usage_agents,last_used?}]}
//   files:目录带尾 "/"、文件不带(server walkSkillFiles);calls/tasks/usage_agents 为调用账本聚合
// - GET    /api/skills/missing → {missing:[{skill,calls,agents,last_used}]}(被点名但不存在)
// - GET    /api/skills/{name}/usage?limit=N → {calls:[{ts,agent_key,task_id,session_id,args_len}]}
// - GET    /api/skills/{name}/files → {files:string[]}(目录尾 "/")
// - GET/PUT/DELETE /api/skills/{name}/files/{path...}(通配路由;服务端解码一次 → 逐段 encodeURIComponent 后按 "/" 拼)
//   PUT body {content};DELETE → {deleted}
// - POST   /api/skills body {name,description,license?,compatibility?,mcps?,instructions?} → 201 {name}
// - POST   /api/skills/upload multipart 字段 file(±?overwrite=true)→ 201 {name,files};已存在 409
// - DELETE /api/skills/{name} → {deleted}
// - PUT    /api/skills/{name}/meta body 指针字段(mcps/description/license/compatibility,传了才改)
// - POST   /api/skills/{name}/dirs body {path} → 201 {dir}
// - GET    /api/visibility/skill/{name} → {agents:[id串]}
// - POST   /api/visibility/skill/toggle body {agent_id(字符串数字),skill_name,visible} → {ok}
// - 侧列表:GET /api/agents、GET /api/mcp(新建技能的 MCP/可见性勾选)
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { setApiBase, setApiToken } from "../../lib/api";
import { buildTree, fileUrlPath, filterSkillsByPhase, validateSkillName, useSkillsStore } from "../useSkillsStore";

const BASE = "http://127.0.0.1:18787";

function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}

const fetchMock = vi.fn<typeof fetch>();

/** GET /api/skills 的行(解压目录两技能:一个有调用统计,一个全新)。 */
function skillDto(overrides: Record<string, unknown> = {}) {
  return {
    name: "nmap-guide",
    description: "Nmap 使用指南",
    license: "MIT",
    compatibility: "linux",
    mcps: ["nuclei"],
    phases: ["recon", "shared"],
    files: ["SKILL.md", "scripts/", "scripts/recon.py", "references/"],
    calls: 7,
    tasks: 3,
    usage_agents: ["worker", "planner"],
    last_used: "2026-11-22T10:00:00Z",
    ...overrides,
  };
}

/** 全套路由桩:列表/缺失/agents/mcp/可见性/文件读。 */
function mockBaseRoutes(skills: unknown[] = [skillDto()]) {
  fetchMock.mockImplementation((input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const method = (init?.method ?? "GET").toUpperCase();
    if (url.endsWith("/api/skills") && method === "GET") {
      return Promise.resolve(jsonResponse(200, { skills }));
    }
    if (url.endsWith("/api/skills/missing")) {
      return Promise.resolve(
        jsonResponse(200, {
          missing: [{ skill: "sqli-deepdive", calls: 4, agents: ["worker"], last_used: "2026-11-21T09:00:00Z" }],
        }),
      );
    }
    if (url.endsWith("/api/agents")) {
      return Promise.resolve(
        jsonResponse(200, {
          agents: [
            { id: "3", key: "worker", name: "执行者", builtin: true, enabled: true, role: "worker" },
            { id: "5", key: "recon_bot", name: "侦察机器人", builtin: false, enabled: true, role: "assistant" },
          ],
        }),
      );
    }
    if (url.endsWith("/api/mcp")) {
      return Promise.resolve(jsonResponse(200, { servers: [{ id: 1, name: "nuclei" }, { id: 2, name: "burp" }] }));
    }
    if (url.includes("/api/visibility/skill/") && method === "GET") {
      return Promise.resolve(jsonResponse(200, { agents: ["3"] }));
    }
    if (url.endsWith("/api/skills") && method === "POST") {
      const body = JSON.parse(String(init?.body ?? "{}")) as { name?: string };
      return Promise.resolve(jsonResponse(201, { name: body.name ?? "" }));
    }
    if (url.includes("/api/skills/upload") && method === "POST") {
      return Promise.resolve(jsonResponse(201, { name: "packed-skill", files: 12 }));
    }
    if (url.includes("/api/skills/nmap-guide/files/") && method === "GET") {
      return Promise.resolve(jsonResponse(200, { content: "# 指南", file: "SKILL.md" }));
    }
    if (url.includes("/api/skills/nmap-guide/usage")) {
      return Promise.resolve(
        jsonResponse(200, {
          calls: [
            { ts: "2026-11-22T10:00:00Z", agent_key: "worker", task_id: 42, session_id: "", args_len: 128 },
            { ts: "2026-11-21T08:00:00Z", agent_key: "", task_id: 0, session_id: "conv-9", args_len: 0 },
          ],
        }),
      );
    }
    return Promise.reject(new Error(`未匹配的请求: ${method} ${url}`));
  });
}

function callsByUrl(substr: string) {
  return fetchMock.mock.calls.filter((c) => String(c[0]).includes(substr));
}

beforeEach(() => {
  setApiBase(BASE);
  setApiToken("jwt-1");
  vi.stubGlobal("fetch", fetchMock);
  fetchMock.mockReset();
  useSkillsStore.getState().reset();
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("纯函数(树构建/路径编码/名称校验)", () => {
  it("buildTree:目录带尾斜杠建节点,文件补父目录,目录在前按名排序", () => {
    const tree = buildTree([
      "SKILL.md",
      "scripts/",
      "scripts/recon.py",
      "references/",
      "assets/img/logo.png",
      "assets/",
    ]);
    expect(tree.map((n) => n.name)).toEqual(["assets", "references", "scripts", "SKILL.md"]);
    const scripts = tree.find((n) => n.name === "scripts")!;
    expect(scripts.type).toBe("dir");
    expect(scripts.path).toBe("scripts"); // 无尾斜杠
    expect(scripts.children.map((c) => c.name)).toEqual(["recon.py"]);
    const assets = tree.find((n) => n.name === "assets")!;
    expect(assets.children[0]).toMatchObject({ name: "img", type: "dir", path: "assets/img" });
    expect(assets.children[0].children[0]).toMatchObject({ name: "logo.png", type: "file", path: "assets/img/logo.png" });
  });

  it("filterSkillsByPhase:空 phase=全部;否则按 phases 包含过滤", () => {
    const list = [
      { name: "a", phases: ["recon"] },
      { name: "b", phases: ["vuln_test", "shared"] },
      { name: "c" },
    ];
    expect(filterSkillsByPhase(list, "").map((s) => s.name)).toEqual(["a", "b", "c"]);
    expect(filterSkillsByPhase(list, "shared").map((s) => s.name)).toEqual(["b"]);
    expect(filterSkillsByPhase(list, "recon").map((s) => s.name)).toEqual(["a"]);
    expect(filterSkillsByPhase(list, "lateral")).toEqual([]);
  });

  it("fileUrlPath:逐段 encodeURIComponent 后按 / 拼(中文/空格编码,斜杠保留)", () => {
    expect(fileUrlPath("SKILL.md")).toBe("SKILL.md");
    expect(fileUrlPath("scripts/中文 说明.py")).toBe(
      `scripts/${encodeURIComponent("中文 说明.py")}`,
    );
    expect(fileUrlPath("a/b/c.txt")).toBe("a/b/c.txt");
  });

  it("validateSkillName:镜像 server 规则(小写字母或中文开头/仅字母数字连字符/无连续连字符)", () => {
    expect(validateSkillName("nmap-guide")).toBe("");
    expect(validateSkillName("中文技能")).toBe("");
    expect(validateSkillName("")).not.toBe("");
    expect(validateSkillName("Bad Key")).not.toBe("");
    expect(validateSkillName("-abc")).not.toBe("");
    expect(validateSkillName("abc-")).not.toBe("");
    expect(validateSkillName("a--b")).not.toBe("");
    expect(validateSkillName("a.b")).not.toBe("");
  });
});

describe("load(列表 + 缺失 + 侧列表 + 可见性)", () => {
  it("GET /api/skills 映射 camelCase;missing/agents/mcp/visibility 落地", async () => {
    mockBaseRoutes();
    await useSkillsStore.getState().load();
    const s = useSkillsStore.getState();
    expect(s.loading).toBe(false);
    expect(s.items).toHaveLength(1);
    const sk = s.items[0];
    expect(sk).toMatchObject({
      name: "nmap-guide",
      description: "Nmap 使用指南",
      license: "MIT",
      compatibility: "linux",
      mcps: ["nuclei"],
      phases: ["recon", "shared"],
      calls: 7,
      tasks: 3,
      usageAgents: ["worker", "planner"],
      lastUsed: "2026-11-22T10:00:00Z",
    });
    expect(sk.files).toContain("scripts/recon.py");
    expect(sk.files).toContain("scripts/"); // 目录尾斜杠保留(树构建依据)
    expect(s.missing).toEqual([
      { skill: "sqli-deepdive", calls: 4, agents: ["worker"], lastUsed: "2026-11-21T09:00:00Z" },
    ]);
    expect(s.agents.map((a) => a.id)).toEqual(["3", "5"]);
    expect(s.mcpNames).toEqual(["nuclei", "burp"]);
    expect(s.visibility["nmap-guide"]).toEqual(["3"]);
  });

  it("列表失败 → error 且清空;侧列表失败不阻塞主列表", async () => {
    fetchMock.mockImplementation((input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith("/api/skills")) return Promise.resolve(jsonResponse(500, { error: "技能目录不可读" }));
      if (url.endsWith("/api/skills/missing")) return Promise.reject(new Error("network down"));
      if (url.endsWith("/api/agents")) return Promise.reject(new Error("network down"));
      if (url.endsWith("/api/mcp")) return Promise.reject(new Error("network down"));
      return Promise.reject(new Error(`未匹配: ${url}`));
    });
    await useSkillsStore.getState().load();
    const s = useSkillsStore.getState();
    expect(s.error).toBe("技能目录不可读");
    expect(s.items).toHaveLength(0);
    expect(s.agents).toHaveLength(0); // best-effort 失败回落空
  });
});

describe("select(技能概览 / 文件读取)", () => {
  it("select(skill,null):拉最近调用 usage?limit=20 并映射", async () => {
    mockBaseRoutes();
    await useSkillsStore.getState().load();
    await useSkillsStore.getState().select("nmap-guide", null);
    const s = useSkillsStore.getState();
    const usageCall = callsByUrl("/api/skills/nmap-guide/usage")[0];
    expect(String(usageCall[0])).toContain("/api/skills/nmap-guide/usage?limit=20");
    expect(s.selectedSkill).toBe("nmap-guide");
    expect(s.selectedPath).toBeNull();
    expect(s.usageCalls).toEqual([
      { ts: "2026-11-22T10:00:00Z", agentKey: "worker", taskId: 42, sessionId: "", argsLen: 128 },
      { ts: "2026-11-21T08:00:00Z", agentKey: "", taskId: 0, sessionId: "conv-9", argsLen: 0 },
    ]);
    expect(s.usageLoading).toBe(false);
  });

  it("select(skill,path):GET files/{path} 逐段编码,content 落草稿且 dirty 复位", async () => {
    fetchMock.mockImplementation((input: RequestInfo | URL) => {
      // mock 侧解码后匹配(编码断言另做);服务端通配路由 {file...} 同样解码一次
      const url = decodeURIComponent(String(input));
      if (url.includes("/api/skills/中文技能/files/scripts/侦察 run.py")) {
        return Promise.resolve(jsonResponse(200, { content: "print(1)", file: "scripts/侦察 run.py" }));
      }
      return Promise.reject(new Error(`未匹配: ${url}`));
    });
    await useSkillsStore.getState().select("中文技能", "scripts/侦察 run.py");
    const expected = `/api/skills/${encodeURIComponent("中文技能")}/files/${fileUrlPath("scripts/侦察 run.py")}`;
    expect(String(fetchMock.mock.calls[0][0])).toContain(expected);
    const s = useSkillsStore.getState();
    expect(s.fileContent).toBe("print(1)");
    expect(s.dirty).toBe(false);
    expect(s.fileLoading).toBe(false);
  });

  it("select(skill,null) 清空文件草稿;读文件失败落 fileError", async () => {
    fetchMock.mockImplementation(() => Promise.resolve(jsonResponse(404, { error: "file not found" })));
    useSkillsStore.setState({ fileContent: "旧内容", dirty: true, selectedSkill: "x" });
    await useSkillsStore.getState().select("nmap-guide", "missing.md");
    expect(useSkillsStore.getState().fileContent).toBe("");
    expect(useSkillsStore.getState().dirty).toBe(false);
    expect(useSkillsStore.getState().fileError).toBe("file not found");
    // 回到概览:usage 失败静默清空(不阻塞)
    fetchMock.mockImplementation(() => Promise.resolve(jsonResponse(500, { error: "boom" })));
    await useSkillsStore.getState().select("nmap-guide", null);
    expect(useSkillsStore.getState().usageCalls).toEqual([]);
  });
});

describe("文件写/删(路径编码)", () => {
  it("saveFile:PUT files/{path} body {content},成功后 dirty 复位", async () => {
    fetchMock.mockImplementation((input: RequestInfo | URL) => {
      const url = decodeURIComponent(String(input));
      if (url.includes("/files/scripts/侦察.py")) return Promise.resolve(jsonResponse(200, { ok: true }));
      return Promise.reject(new Error(`未匹配: ${url}`));
    });
    useSkillsStore.setState({
      selectedSkill: "nmap-guide",
      selectedPath: "scripts/侦察.py",
      fileContent: "#!/usr/bin/env python3",
      dirty: true,
    });
    const ok = await useSkillsStore.getState().saveFile();
    expect(ok).toBe(true);
    const call = callsByUrl("/files/")[0];
    expect(String(call[0])).toContain(`/api/skills/nmap-guide/files/${fileUrlPath("scripts/侦察.py")}`);
    expect(call[1]?.method).toBe("PUT");
    expect(JSON.parse(String(call[1]?.body))).toEqual({ content: "#!/usr/bin/env python3" });
    expect(useSkillsStore.getState().dirty).toBe(false);
    expect(useSkillsStore.getState().saving).toBe(false);
  });

  it("saveFile:无选中文件不发请求;失败落 error 返回 false", async () => {
    mockBaseRoutes();
    const ok = await useSkillsStore.getState().saveFile();
    expect(ok).toBe(false);
    expect(fetchMock).not.toHaveBeenCalled();
    fetchMock.mockImplementation(() => Promise.resolve(jsonResponse(400, { error: "非法路径" })));
    useSkillsStore.setState({ selectedSkill: "nmap-guide", selectedPath: "../escape", fileContent: "x", dirty: true });
    const bad = await useSkillsStore.getState().saveFile();
    expect(bad).toBe(false);
    expect(useSkillsStore.getState().error).toBe("非法路径");
  });

  it("deletePath:DELETE files/{path};删中当前文件收起编辑器", async () => {
    mockBaseRoutes();
    useSkillsStore.setState({ selectedSkill: "nmap-guide", selectedPath: "scripts/recon.py" });
    fetchMock.mockImplementation((input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = (init?.method ?? "GET").toUpperCase();
      if (url.endsWith("/api/skills/nmap-guide/files/scripts/recon.py") && method === "DELETE") {
        return Promise.resolve(jsonResponse(200, { deleted: "scripts/recon.py" }));
      }
      if (url.endsWith("/api/skills") && method === "GET") {
        return Promise.resolve(jsonResponse(200, { skills: [skillDto()] }));
      }
      return Promise.reject(new Error(`未匹配: ${method} ${url}`));
    });
    const ok = await useSkillsStore.getState().deletePath("nmap-guide", "scripts/recon.py");
    expect(ok).toBe(true);
    const call = callsByUrl("/files/scripts/recon.py")[0];
    expect(call[1]?.method).toBe("DELETE");
    expect(useSkillsStore.getState().selectedPath).toBeNull(); // 删的是打开中的文件 → 收起
    expect(fetchMock.mock.calls.some((c) => String(c[0]).endsWith("/api/skills"))).toBe(true); // 刷新列表
  });
});

describe("新建 / 上传 / 删除技能", () => {
  it("createSkill:POST body 全字段 + 初始可见性逐 agent toggle + 重拉列表", async () => {
    mockBaseRoutes([skillDto(), skillDto({ name: "sqli-deepdive", calls: 0, tasks: 0, usage_agents: [] })]);
    const ok = await useSkillsStore.getState().createSkill({
      name: "sqli-deepdive",
      description: "SQL 注入深入利用",
      license: "MIT",
      compatibility: "",
      mcps: ["burp"],
      instructions: "## 步骤",
      visibility: ["5"],
    });
    expect(ok).toBe(true);
    const post = callsByUrl("/api/skills").find((c) => (c[1]?.method as string) === "POST" && !String(c[0]).includes("/upload"));
    expect(post).toBeTruthy();
    expect(JSON.parse(String(post![1]?.body))).toEqual({
      name: "sqli-deepdive",
      description: "SQL 注入深入利用",
      license: "MIT",
      compatibility: "",
      mcps: ["burp"],
      instructions: "## 步骤",
    });
    const toggle = fetchMock.mock.calls.find(
      (c) => String(c[0]).includes("/api/visibility/skill/toggle") && (c[1]?.method as string) === "POST",
    );
    expect(JSON.parse(String(toggle?.[1]?.body))).toEqual({ agent_id: "5", skill_name: "sqli-deepdive", visible: true });
    expect(useSkillsStore.getState().items.map((x) => x.name)).toContain("sqli-deepdive");
  });

  it("createSkill:非法名称客户端拒绝不发请求;空描述拒绝", async () => {
    mockBaseRoutes();
    expect(await useSkillsStore.getState().createSkill({ name: "Bad Key", description: "x" })).toBe(false);
    expect(await useSkillsStore.getState().createSkill({ name: "abc", description: "  " })).toBe(false);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("uploadZip:POST /api/skills/upload FormData 含 file 字段,非 JSON 头,带 token;成功重拉列表", async () => {
    mockBaseRoutes([skillDto(), skillDto({ name: "packed-skill", calls: 0, tasks: 0, usage_agents: [], files: ["SKILL.md"] })]);
    const file = new File(["PK"], "packed-skill.zip", { type: "application/zip" });
    const r = await useSkillsStore.getState().uploadZip(file, false);
    expect(r).toMatchObject({ ok: true, name: "packed-skill", files: 12 });
    const call = callsByUrl("/api/skills/upload")[0];
    expect(String(call[0])).toBe(`${BASE}/api/skills/upload`);
    expect(call[1]?.method).toBe("POST");
    const fd = call[1]?.body as FormData;
    expect(fd).toBeInstanceOf(FormData);
    expect(fd.get("file")).toBe(file); // 字段名 file(server r.FormFile("file"))
    const headers = call[1]?.headers as Record<string, string>;
    expect(headers["Content-Type"]).toBeUndefined();
    expect(headers.Authorization).toBe("Bearer jwt-1");
    expect(useSkillsStore.getState().uploading).toBe(false);
    expect(useSkillsStore.getState().items.map((x) => x.name)).toContain("packed-skill");
  });

  it("uploadZip:409 已存在 → conflict;带 overwrite=true 重传成功", async () => {
    fetchMock.mockImplementation((input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = (init?.method ?? "GET").toUpperCase();
      if (url.includes("/api/skills/upload") && method === "POST") {
        if (url.includes("overwrite=true")) return Promise.resolve(jsonResponse(201, { name: "nmap-guide", files: 3 }));
        return Promise.resolve(jsonResponse(409, { error: "skill 已存在:nmap-guide(如需覆盖请确认后重试)" }));
      }
      if (url.endsWith("/api/skills") && method === "GET") return Promise.resolve(jsonResponse(200, { skills: [skillDto()] }));
      return Promise.reject(new Error(`未匹配: ${method} ${url}`));
    });
    const file = new File(["PK"], "nmap-guide.zip");
    const first = await useSkillsStore.getState().uploadZip(file, false);
    expect(first).toMatchObject({ ok: false, conflict: true });
    expect(useSkillsStore.getState().error).toContain("已存在");
    const second = await useSkillsStore.getState().uploadZip(file, true);
    expect(second).toMatchObject({ ok: true, name: "nmap-guide" });
    expect(String(callsByUrl("overwrite=true")[0][0])).toContain("/api/skills/upload?overwrite=true");
  });

  it("deleteSkill:DELETE /api/skills/{name} 后重拉并清空选中", async () => {
    mockBaseRoutes([]);
    useSkillsStore.setState({ selectedSkill: "nmap-guide", selectedPath: "SKILL.md", fileContent: "x" });
    fetchMock.mockImplementation((input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = (init?.method ?? "GET").toUpperCase();
      if (url.endsWith("/api/skills/nmap-guide") && method === "DELETE") {
        return Promise.resolve(jsonResponse(200, { deleted: "nmap-guide" }));
      }
      if (url.endsWith("/api/skills") && method === "GET") return Promise.resolve(jsonResponse(200, { skills: [] }));
      return Promise.reject(new Error(`未匹配: ${method} ${url}`));
    });
    const ok = await useSkillsStore.getState().deleteSkill("nmap-guide");
    expect(ok).toBe(true);
    expect(useSkillsStore.getState().selectedSkill).toBeNull();
    expect(useSkillsStore.getState().fileContent).toBe("");
    expect(useSkillsStore.getState().items).toHaveLength(0);
  });
});

describe("目录/文件新建与 meta/可见性", () => {
  it("createDir:POST /api/skills/{name}/dirs body {path} → 重拉", async () => {
    mockBaseRoutes();
    fetchMock.mockImplementation((input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = (init?.method ?? "GET").toUpperCase();
      if (url.endsWith("/api/skills/nmap-guide/dirs") && method === "POST") {
        return Promise.resolve(jsonResponse(201, { dir: "scripts/archive" }));
      }
      if (url.endsWith("/api/skills") && method === "GET") return Promise.resolve(jsonResponse(200, { skills: [skillDto()] }));
      return Promise.reject(new Error(`未匹配: ${method} ${url}`));
    });
    const ok = await useSkillsStore.getState().createDir("nmap-guide", "scripts/archive");
    expect(ok).toBe(true);
    const call = callsByUrl("/dirs")[0];
    expect(JSON.parse(String(call[1]?.body))).toEqual({ path: "scripts/archive" });
  });

  it("createFile:PUT 空内容建文件并选中;空名不发请求", async () => {
    mockBaseRoutes();
    fetchMock.mockImplementation((input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = (init?.method ?? "GET").toUpperCase();
      if (url.includes("/api/skills/nmap-guide/files/notes.md") && method === "PUT") {
        return Promise.resolve(jsonResponse(200, { ok: true }));
      }
      if (url.endsWith("/api/skills") && method === "GET") return Promise.resolve(jsonResponse(200, { skills: [skillDto()] }));
      return Promise.reject(new Error(`未匹配: ${method} ${url}`));
    });
    const ok = await useSkillsStore.getState().createFile("nmap-guide", "notes.md");
    expect(ok).toBe(true);
    const call = callsByUrl("/files/notes.md")[0];
    expect(call[1]?.method).toBe("PUT");
    expect(JSON.parse(String(call[1]?.body))).toEqual({ content: "" });
    expect(useSkillsStore.getState().selectedPath).toBe("notes.md");
    expect(await useSkillsStore.getState().createFile("nmap-guide", "  ")).toBe(false);
  });

  it("toggleSkillMcp:PUT meta body {mcps};失败落 error", async () => {
    mockBaseRoutes();
    await useSkillsStore.getState().load(); // 先有列表(当前 mcps=["nuclei"])
    fetchMock.mockImplementation((input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = (init?.method ?? "GET").toUpperCase();
      if (url.endsWith("/api/skills/nmap-guide/meta") && method === "PUT") {
        return Promise.resolve(jsonResponse(200, { ok: true }));
      }
      if (url.endsWith("/api/skills") && method === "GET") return Promise.resolve(jsonResponse(200, { skills: [skillDto()] }));
      return Promise.reject(new Error(`未匹配: ${method} ${url}`));
    });
    const ok = await useSkillsStore.getState().toggleSkillMcp("nmap-guide", "burp", true);
    expect(ok).toBe(true);
    const call = callsByUrl("/meta")[0];
    // server 用指针字段:mcps 传了才改 → 恒提交完整数组
    expect(JSON.parse(String(call[1]?.body))).toEqual({ mcps: ["nuclei", "burp"] });
    fetchMock.mockImplementation(() => Promise.resolve(jsonResponse(400, { error: "SKILL.md has no YAML frontmatter" })));
    expect(await useSkillsStore.getState().toggleSkillMcp("nmap-guide", "burp", false)).toBe(false);
    expect(useSkillsStore.getState().error).toContain("frontmatter");
  });

  it("toggleVisibility:POST toggle body agent_id 为字符串;成功后重查可见性", async () => {
    mockBaseRoutes();
    await useSkillsStore.getState().load();
    fetchMock.mockImplementation((input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = (init?.method ?? "GET").toUpperCase();
      if (url.includes("/api/visibility/skill/toggle") && method === "POST") {
        return Promise.resolve(jsonResponse(200, { ok: true }));
      }
      if (url.includes("/api/visibility/skill/nmap-guide") && method === "GET") {
        return Promise.resolve(jsonResponse(200, { agents: ["3", "5"] }));
      }
      return Promise.reject(new Error(`未匹配: ${method} ${url}`));
    });
    const ok = await useSkillsStore.getState().toggleVisibility("nmap-guide", "5");
    expect(ok).toBe(true);
    const body = JSON.parse(String(callsByUrl("/api/visibility/skill/toggle")[0][1]?.body));
    expect(body).toEqual({ agent_id: "5", skill_name: "nmap-guide", visible: true });
    expect(useSkillsStore.getState().visibility["nmap-guide"]).toEqual(["3", "5"]);
  });
});

describe("reset", () => {
  it("清空列表/选中/草稿/缺失/侧列表", async () => {
    mockBaseRoutes();
    await useSkillsStore.getState().load();
    await useSkillsStore.getState().select("nmap-guide", null);
    useSkillsStore.getState().reset();
    const s = useSkillsStore.getState();
    expect(s.items).toHaveLength(0);
    expect(s.missing).toHaveLength(0);
    expect(s.agents).toHaveLength(0);
    expect(s.mcpNames).toHaveLength(0);
    expect(s.visibility).toEqual({});
    expect(s.selectedSkill).toBeNull();
    expect(s.selectedPath).toBeNull();
    expect(s.usageCalls).toHaveLength(0);
    expect(s.fileContent).toBe("");
    expect(s.dirty).toBe(false);
  });
});
