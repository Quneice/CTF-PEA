import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { scopeRulesToText, parseScopeText } from "../../lib/companyScope";
import { useTaskOverviewStore } from "../useTaskOverviewStore";

function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}

const fetchMock = vi.fn<typeof fetch>();

beforeEach(() => {
  vi.stubGlobal("fetch", fetchMock);
  fetchMock.mockReset();
  useTaskOverviewStore.getState().close();
});

afterEach(() => {
  vi.unstubAllGlobals();
});

/** 变更端点的旁路桩:返回 Response 生效,undefined 落回 happy-path。 */
type ExtraHandler = (url: string, method: string, init?: RequestInit) => Response | undefined;

/** 标准 happy-path 桩:覆盖 refresh() 的六个端点;extra 可注入变更端点。 */
function mockHappyPath(taskId = "7", extra?: ExtraHandler) {
  fetchMock.mockImplementation((input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const method = init?.method ?? "GET";
    const overridden = extra?.(url, method, init);
    if (overridden) return Promise.resolve(overridden);
    if (method === "GET" && url === `/api/tasks/${taskId}/goals`) {
      return Promise.resolve(
        jsonResponse(200, {
          goals: [
            { id: 1, text: "拿到后台权限", vulnclass: "web", state: "open", origin: "human", ts: "2026-11-22T08:00:00Z" },
            { id: 2, text: "获取管理员会话", state: "met", origin: "agent", ts: "2026-11-22T09:00:00Z" },
          ],
        }),
      );
    }
    if (method === "GET" && url === `/api/tasks/${taskId}/constraints`) {
      return Promise.resolve(
        jsonResponse(200, {
          constraints: [{ id: 3, kind: "deny", text: "不得攻击 192.168.0.0/16", origin: "agent", ts: "2026-11-22T07:00:00Z" }],
        }),
      );
    }
    if (method === "GET" && url === `/api/tasks/${taskId}/scope`) {
      return Promise.resolve(
        jsonResponse(200, {
          scope: [
            { id: 5, task_id: 7, kind: "root_domain", domain: "example.com", source: "manual" },
            { id: 6, task_id: 99, kind: "company", company_id: 11, company_name: "示例集团", source: "agent" },
          ],
        }),
      );
    }
    if (method === "GET" && url === `/api/exploration/intents?task=${taskId}&limit=300`) {
      return Promise.resolve(
        jsonResponse(200, [
          { id: 9, payload: '{"summary":"爆破登录口"}', state: "blocked", origin: "planner", ts: "2026-11-22T10:00:00Z" },
          { id: 10, payload: '{"summary":"目录扫描"}', state: "open", origin: "planner", ts: "2026-11-22T10:01:00Z" },
        ]),
      );
    }
    if (method === "GET" && url === `/api/llm/records/by-model?task=${taskId}`) {
      return Promise.resolve(
        jsonResponse(200, {
          models: [
            { model: "gpt-test", calls: 3, input_tokens: 1500, output_tokens: 2500, cache_read_tokens: 500, cache_write_tokens: 100 },
          ],
        }),
      );
    }
    if (method === "GET" && url === `/api/tasks/${taskId}/llm/resolution`) {
      return Promise.resolve(
        jsonResponse(200, {
          mainagent: { profile_id: 4, name: "主配置", format: "openai", model: "gpt-test", source: "task_chain", available: true },
          planner: { name: "", format: "", model: "", source: "global", available: false, reason: "没有可用的 LLM 配置" },
          worker: { profile_id: 4, name: "主配置", format: "openai", model: "gpt-test", source: "agent_binding", available: true },
        }),
      );
    }
    return Promise.reject(new TypeError("unexpected " + method + " " + url));
  });
}

describe("useTaskOverviewStore.open(总览数据装配)", () => {
  it("并行装配 goals/constraints/scope/intents/tokenByModel/llmResolution 并映射字段", async () => {
    mockHappyPath();
    await useTaskOverviewStore.getState().open("7");
    const s = useTaskOverviewStore.getState();
    expect(s.taskId).toBe("7");
    expect(s.loading).toBe(false);

    // goals
    expect(s.goals).toHaveLength(2);
    expect(s.goals[0]).toEqual({
      id: "1",
      text: "拿到后台权限",
      vulnclass: "web",
      state: "open",
      origin: "human",
      ts: "2026-11-22T08:00:00Z",
    });
    expect(s.goals[1].vulnclass).toBe("");

    // constraints
    expect(s.constraints).toEqual([
      { id: "3", kind: "deny", text: "不得攻击 192.168.0.0/16", origin: "agent", ts: "2026-11-22T07:00:00Z" },
    ]);

    // scope(行内 id/taskId 保持字符串;公司行带 companyName)
    expect(s.scope).toEqual([
      { id: "5", taskId: "7", kind: "root_domain", value: "", domain: "example.com", net: "", companyName: "", source: "manual", reason: "" },
      { id: "6", taskId: "99", kind: "company", value: "", domain: "", net: "", companyName: "示例集团", source: "agent", reason: "" },
    ]);

    // intents
    expect(s.intents).toHaveLength(2);
    expect(s.intents[0].id).toBe("9");
    expect(s.intents[0].state).toBe("blocked");
    expect(s.intents[0].payload).toBe('{"summary":"爆破登录口"}');

    // tokenByModel( snake→camel )
    expect(s.tokenByModel).toEqual([
      { model: "gpt-test", calls: 3, inputTokens: 1500, outputTokens: 2500, cacheReadTokens: 500, cacheWriteTokens: 100 },
    ]);

    // llmResolution(按角色 key)
    expect(s.llmResolution.mainagent?.model).toBe("gpt-test");
    expect(s.llmResolution.mainagent?.profileId).toBe(4);
    expect(s.llmResolution.planner?.available).toBe(false);
    expect(s.llmResolution.worker?.source).toBe("agent_binding");
  });

  it("部分端点失败降级:scope 503 / by-model 500 / resolution 404 不阻塞其余数据", async () => {
    fetchMock.mockImplementation((input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = init?.method ?? "GET";
      if (method === "GET" && url === "/api/tasks/7/goals") {
        return Promise.resolve(jsonResponse(200, { goals: [{ id: 1, text: "唯一目标", state: "open" }] }));
      }
      if (method === "GET" && url === "/api/tasks/7/scope") {
        return Promise.resolve(jsonResponse(503, { error: "asset store 未启用", code: "http_503" }));
      }
      if (method === "GET" && url === "/api/llm/records/by-model?task=7") {
        return Promise.resolve(jsonResponse(500, { error: "boom", code: "http_500" }));
      }
      if (method === "GET" && url === "/api/tasks/7/llm/resolution") {
        return Promise.resolve(jsonResponse(404, { error: "task not found", code: "http_404" }));
      }
      if (method === "GET" && url.includes("/api/tasks/7/constraints")) return Promise.resolve(jsonResponse(200, { constraints: [] }));
      if (method === "GET" && url.includes("/api/exploration/intents")) return Promise.resolve(jsonResponse(200, []));
      return Promise.reject(new TypeError("unexpected " + method + " " + url));
    });
    await useTaskOverviewStore.getState().open("7");
    const s = useTaskOverviewStore.getState();
    expect(s.loading).toBe(false);
    expect(s.goals.map((g) => g.text)).toEqual(["唯一目标"]);
    expect(s.constraints).toEqual([]);
    expect(s.scope).toEqual([]);
    expect(s.intents).toEqual([]);
    expect(s.tokenByModel).toEqual([]);
    expect(s.llmResolution).toEqual({});
  });
});

describe("useTaskOverviewStore goals CRUD", () => {
  it("addGoal:POST /tasks/{id}/goals body {text,vulnclass},成功后刷新列表", async () => {
    mockHappyPath(
      "7",
      (url, method) =>
        method === "POST" && url === "/api/tasks/7/goals"
          ? jsonResponse(200, { id: 20, text: "新目标", vulnclass: "sqli", state: "open", origin: "human" })
          : undefined,
    );
    await useTaskOverviewStore.getState().open("7");
    const goalsGets = fetchMock.mock.calls.filter(
      ([u, init]) => String(u) === "/api/tasks/7/goals" && (init?.method ?? "GET") === "GET",
    ).length;

    // 新增成功(server 返回创建后的 goalDTO,store 重新 GET goals)
    expect(
      await useTaskOverviewStore.getState().addGoal("7", " 新目标 ", " sqli "),
    ).toBe(true);
    const post = fetchMock.mock.calls.find(
      ([u, init]) => String(u) === "/api/tasks/7/goals" && init?.method === "POST",
    );
    expect(post).toBeTruthy();
    expect(JSON.parse(String(post![1]?.body))).toEqual({ text: "新目标", vulnclass: "sqli" });
    const goalsGetsAfter = fetchMock.mock.calls.filter(
      ([u, init]) => String(u) === "/api/tasks/7/goals" && (init?.method ?? "GET") === "GET",
    ).length;
    expect(goalsGetsAfter).toBe(goalsGets + 1); // 成功后刷新

    // 空文本直接拒绝,不发请求
    fetchMock.mockClear();
    expect(await useTaskOverviewStore.getState().addGoal("7", "   ")).toBe(false);
    expect(fetchMock.mock.calls).toHaveLength(0);

    // 失败 → 返回 false 且不刷新
    fetchMock.mockClear();
    fetchMock.mockImplementation((input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = init?.method ?? "GET";
      if (method === "POST" && url === "/api/tasks/7/goals") {
        return Promise.resolve(jsonResponse(409, { error: "任务正在删除,无法新增目标", code: "http_409" }));
      }
      return Promise.reject(new TypeError("unexpected " + method + " " + url));
    });
    expect(await useTaskOverviewStore.getState().addGoal("7", "x")).toBe(false);
    expect(useTaskOverviewStore.getState().goalsBusy).toBe(false);
    expect(useTaskOverviewStore.getState().goalsError).toBe("任务正在删除,无法新增目标");
  });

  it("updateGoal:PATCH /tasks/{id}/goals/{gid} body {text,vulnclass},成功后刷新", async () => {
    mockHappyPath(
      "7",
      (url, method) =>
        method === "PATCH" && url === "/api/tasks/7/goals/1"
          ? jsonResponse(200, { id: 1, text: "改后的目标", state: "open" })
          : undefined,
    );
    await useTaskOverviewStore.getState().open("7");
    expect(await useTaskOverviewStore.getState().updateGoal("7", "1", "改后的目标", "")).toBe(true);
    const patch = fetchMock.mock.calls.find(
      ([u, init]) => String(u) === "/api/tasks/7/goals/1" && init?.method === "PATCH",
    );
    expect(patch).toBeTruthy();
    expect(JSON.parse(String(patch![1]?.body))).toEqual({ text: "改后的目标", vulnclass: "" });
    const gets = fetchMock.mock.calls.filter(
      ([u, init]) => String(u) === "/api/tasks/7/goals" && (init?.method ?? "GET") === "GET",
    ).length;
    expect(gets).toBeGreaterThanOrEqual(2); // open 一次 + 更新后一次
  });

  it("deleteGoal:DELETE /tasks/{id}/goals/{gid},乐观移除", async () => {
    mockHappyPath(
      "7",
      (url, method) => (method === "DELETE" && url === "/api/tasks/7/goals/1" ? jsonResponse(200, { ok: true }) : undefined),
    );
    await useTaskOverviewStore.getState().open("7");
    expect(useTaskOverviewStore.getState().goals).toHaveLength(2);
    expect(await useTaskOverviewStore.getState().deleteGoal("7", "1")).toBe(true);
    const del = fetchMock.mock.calls.find(
      ([u, init]) => String(u) === "/api/tasks/7/goals/1" && init?.method === "DELETE",
    );
    expect(del).toBeTruthy();
    expect(useTaskOverviewStore.getState().goals.map((g) => g.id)).toEqual(["2"]);
  });
});

describe("useTaskOverviewStore constraints CRUD", () => {
  it("addConstraint:POST body {text,kind},成功后刷新", async () => {
    mockHappyPath(
      "7",
      (url, method) =>
        method === "POST" && url === "/api/tasks/7/constraints"
          ? jsonResponse(200, { id: 8, kind: "allow", text: "只许 GET 请求", origin: "human" })
          : undefined,
    );
    await useTaskOverviewStore.getState().open("7");
    expect(await useTaskOverviewStore.getState().addConstraint("7", "只许 GET 请求", "allow")).toBe(true);
    const post = fetchMock.mock.calls.find(
      ([u, init]) => String(u) === "/api/tasks/7/constraints" && init?.method === "POST",
    );
    expect(post).toBeTruthy();
    expect(JSON.parse(String(post![1]?.body))).toEqual({ text: "只许 GET 请求", kind: "allow" });

    // kind 非法拒绝(不发请求)
    fetchMock.mockClear();
    expect(await useTaskOverviewStore.getState().addConstraint("7", "x", "maybe")).toBe(false);
    expect(fetchMock.mock.calls).toHaveLength(0);
  });

  it("updateConstraint / deleteConstraint:PATCH·DELETE /constraints/{cid}", async () => {
    mockHappyPath(
      "7",
      (url, method) =>
        method === "PATCH" && url === "/api/tasks/7/constraints/3"
          ? jsonResponse(200, { id: 3, kind: "allow", text: "允许只读探测" })
          : method === "DELETE" && url === "/api/tasks/7/constraints/3"
            ? jsonResponse(200, { ok: true })
            : undefined,
    );
    await useTaskOverviewStore.getState().open("7");
    expect(await useTaskOverviewStore.getState().updateConstraint("7", "3", "允许只读探测", "allow")).toBe(true);
    const patch = fetchMock.mock.calls.find(
      ([u, init]) => String(u) === "/api/tasks/7/constraints/3" && init?.method === "PATCH",
    );
    expect(patch).toBeTruthy();
    expect(JSON.parse(String(patch![1]?.body))).toEqual({ text: "允许只读探测", kind: "allow" });

    expect(await useTaskOverviewStore.getState().deleteConstraint("7", "3")).toBe(true);
    const del = fetchMock.mock.calls.find(
      ([u, init]) => String(u) === "/api/tasks/7/constraints/3" && init?.method === "DELETE",
    );
    expect(del).toBeTruthy();
    expect(useTaskOverviewStore.getState().constraints).toEqual([]);
  });
});

describe("useTaskOverviewStore scope", () => {
  it("addScope:POST /tasks/{id}/scope body {kind,value},成功后刷新", async () => {
    mockHappyPath(
      "7",
      (url, method) =>
        method === "POST" && url === "/api/tasks/7/scope"
          ? jsonResponse(200, { id: 30, task_id: 7, kind: "root_domain", domain: "example.com", source: "manual" })
          : undefined,
    );
    await useTaskOverviewStore.getState().open("7");
    expect(await useTaskOverviewStore.getState().addScope("7", "root_domain", " example.com ")).toBe(true);
    const post = fetchMock.mock.calls.find(
      ([u, init]) => String(u) === "/api/tasks/7/scope" && init?.method === "POST",
    );
    expect(post).toBeTruthy();
    expect(JSON.parse(String(post![1]?.body))).toEqual({ kind: "root_domain", value: "example.com" });
  });

  it("deleteScope:DELETE /tasks/{id}/scope/{sid},乐观移除", async () => {
    mockHappyPath(
      "7",
      (url, method) => (method === "DELETE" && url === "/api/tasks/7/scope/5" ? jsonResponse(200, { ok: true }) : undefined),
    );
    await useTaskOverviewStore.getState().open("7");
    expect(await useTaskOverviewStore.getState().deleteScope("7", "5")).toBe(true);
    const del = fetchMock.mock.calls.find(
      ([u, init]) => String(u) === "/api/tasks/7/scope/5" && init?.method === "DELETE",
    );
    expect(del).toBeTruthy();
    expect(useTaskOverviewStore.getState().scope.map((r) => r.id)).toEqual(["6"]);
  });

  it("importScopeText:逐行 parseScopeText → 逐条 POST(映射 domain→root_domain),roundtrip 值一致,失败行计入 failed", async () => {
    mockHappyPath();
    await useTaskOverviewStore.getState().open("7");

    // 第二条 cidr 让 server 返回 400,其余成功
    fetchMock.mockImplementation((input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = init?.method ?? "GET";
      if (method === "POST" && url === "/api/tasks/7/scope") {
        const body = JSON.parse(String(init?.body)) as { kind: string; value: string };
        if (body.kind === "cidr") return Promise.resolve(jsonResponse(400, { error: "无效 ip/cidr", code: "http_400" }));
        return Promise.resolve(jsonResponse(200, { id: 30, task_id: 7, kind: body.kind, source: "manual" }));
      }
      if (method === "GET" && url === "/api/tasks/7/scope") {
        return Promise.resolve(
          jsonResponse(200, {
            scope: [
              { id: 30, task_id: 7, kind: "root_domain", domain: "example.com", source: "manual" },
              { id: 31, task_id: 7, kind: "ip", net: "10.0.0.1/32", source: "manual" },
              { id: 32, task_id: 7, kind: "keyword", value: "关键词A", source: "manual" },
            ],
          }),
        );
      }
      return Promise.reject(new TypeError("unexpected " + method + " " + url));
    });

    const text = [" example.com ", "10.0.0.0/24", "10.0.0.1", "", "关键词A"].join("\n");
    // roundtrip 前提:lib/companyScope 每行必有归类,scopeRulesToText 与输入行一一对应
    expect(scopeRulesToText(parseScopeText(text)).split("\n")).toEqual([
      "example.com",
      "10.0.0.0/24",
      "10.0.0.1",
      "关键词A",
    ]);

    const result = await useTaskOverviewStore.getState().importScopeText("7", text);
    expect(result).toEqual({ added: 3, failed: ["10.0.0.0/24: 无效 ip/cidr"] });

    const posts = fetchMock.mock.calls.filter(
      ([u, init]) => String(u) === "/api/tasks/7/scope" && init?.method === "POST",
    );
    expect(posts).toHaveLength(4);
    // 逐条 body:domain→root_domain / cidr / ip(bare IP 交 server 归一化) / keyword
    expect(posts.map(([, init]) => JSON.parse(String(init?.body)))).toEqual([
      { kind: "root_domain", value: "example.com" },
      { kind: "cidr", value: "10.0.0.0/24" },
      { kind: "ip", value: "10.0.0.1" },
      { kind: "keyword", value: "关键词A" },
    ]);
    // 导入完成后刷新列表
    expect(useTaskOverviewStore.getState().scope.map((r) => r.id)).toEqual(["30", "31", "32"]);

    // 空文本不发请求
    fetchMock.mockClear();
    expect(await useTaskOverviewStore.getState().importScopeText("7", "\n \n")).toEqual({ added: 0, failed: [] });
    expect(fetchMock.mock.calls).toHaveLength(0);
  });
});

describe("useTaskOverviewStore 意图重跑", () => {
  it("rerunIntent:POST /tasks/{id}/intents/{iid}/rerun,成功后本地置 open 并整表刷新", async () => {
    let rerunDone = false;
    mockHappyPath(
      "7",
      (url, method) => {
        if (method === "POST" && url === "/api/tasks/7/intents/9/rerun") {
          rerunDone = true;
          return jsonResponse(200, { id: "7", reopened: 9, queued: true });
        }
        // 重跑成功后,刷新端点返回 server 侧已置回 open 的意图
        if (rerunDone && method === "GET" && url === "/api/exploration/intents?task=7&limit=300") {
          return jsonResponse(200, [
            { id: 9, payload: '{"summary":"爆破登录口"}', state: "open", origin: "planner", ts: "" },
            { id: 10, payload: '{"summary":"目录扫描"}', state: "open", origin: "planner", ts: "" },
          ]);
        }
        return undefined;
      },
    );
    await useTaskOverviewStore.getState().open("7");
    const callsBefore = fetchMock.mock.calls.length;

    expect(await useTaskOverviewStore.getState().rerunIntent("7", "9")).toBe(true);
    const post = fetchMock.mock.calls.find(
      ([u, init]) => String(u) === "/api/tasks/7/intents/9/rerun" && init?.method === "POST",
    );
    expect(post).toBeTruthy();
    // 整表刷新落地后,9 的状态以 server 为准(open)
    expect(useTaskOverviewStore.getState().intents.find((i) => i.id === "9")?.state).toBe("open");
    // 成功后 load 刷新:总请求数增长(整表重拉)
    expect(fetchMock.mock.calls.length).toBeGreaterThan(callsBefore + 1);
    expect(useTaskOverviewStore.getState().rerunningId).toBeNull();

    // 失败:置回原状态、返回 false、error 可见
    fetchMock.mockImplementation((input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = init?.method ?? "GET";
      if (method === "POST" && url === "/api/tasks/7/intents/10/rerun") {
        return Promise.resolve(jsonResponse(409, { error: "该意图不是可重跑状态(仅 blocked/exhausted/stopped 可重跑)", code: "http_409" }));
      }
      return Promise.reject(new TypeError("unexpected " + method + " " + url));
    });
    expect(await useTaskOverviewStore.getState().rerunIntent("7", "10")).toBe(false);
    expect(useTaskOverviewStore.getState().rerunningId).toBeNull();
    expect(useTaskOverviewStore.getState().error).toBe("该意图不是可重跑状态(仅 blocked/exhausted/stopped 可重跑)");
  });

  it("rerunBlocked:POST /tasks/{id}/intents/rerun-blocked,成功后 blocked 全部置 open 并刷新,返回重开条数", async () => {
    mockHappyPath();
    await useTaskOverviewStore.getState().open("7");
    // 再造一条 blocked(此时 9 已是 open)
    useTaskOverviewStore.setState({
      intents: [
        { id: "9", payload: "", state: "blocked", origin: "planner", ts: "", inherited: false },
        { id: "12", payload: "", state: "blocked", origin: "planner", ts: "", inherited: false },
        { id: "13", payload: "", state: "open", origin: "planner", ts: "", inherited: false },
      ],
    });
    const callsBefore = fetchMock.mock.calls.length;
    fetchMock.mockImplementation((input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = init?.method ?? "GET";
      if (method === "POST" && url === "/api/tasks/7/intents/rerun-blocked") {
        return Promise.resolve(jsonResponse(200, { id: "7", reopened: 2, queued: true }));
      }
      if (method === "GET" && url === "/api/exploration/intents?task=7&limit=300") {
        return Promise.resolve(jsonResponse(200, [])); // 刷新后列表(server 为准)
      }
      return Promise.reject(new TypeError("unexpected " + method + " " + url));
    });
    const n = await useTaskOverviewStore.getState().rerunBlocked("7");
    expect(n).toBe(2);
    const post = fetchMock.mock.calls.find(
      ([u, init]) => String(u) === "/api/tasks/7/intents/rerun-blocked" && init?.method === "POST",
    );
    expect(post).toBeTruthy();
    expect(fetchMock.mock.calls.length).toBeGreaterThan(callsBefore + 1); // 成功后 load 刷新
  });

  it("rerunBlocked 失败 → null + error", async () => {
    useTaskOverviewStore.setState({ taskId: "7", intents: [] });
    fetchMock.mockResolvedValue(jsonResponse(409, { error: "任务正在删除,无法重跑意图", code: "http_409" }));
    expect(await useTaskOverviewStore.getState().rerunBlocked("7")).toBeNull();
    expect(useTaskOverviewStore.getState().error).toBe("任务正在删除,无法重跑意图");
  });
});

describe("useTaskOverviewStore.close(重置)", () => {
  it("close 清空全部状态", async () => {
    mockHappyPath();
    await useTaskOverviewStore.getState().open("7");
    useTaskOverviewStore.getState().close();
    const s = useTaskOverviewStore.getState();
    expect(s.taskId).toBeNull();
    expect(s.goals).toEqual([]);
    expect(s.constraints).toEqual([]);
    expect(s.scope).toEqual([]);
    expect(s.intents).toEqual([]);
    expect(s.tokenByModel).toEqual([]);
    expect(s.llmResolution).toEqual({});
    expect(s.loading).toBe(false);
    expect(s.error).toBeNull();
  });
});
