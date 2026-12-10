import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useTasksStore } from "../useTasksStore";

// Task 3:分类 CRUD + 任务归组(/task-categories*、/tasks/category/batch)+ 模板列表。
// server 契约参照 server/server.go 路由注册与 server/task_categories.go、task_templates.go。

function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}

const fetchMock = vi.fn<typeof fetch>();

function category(id: number, name: string, extra: Record<string, unknown> = {}) {
  return {
    id,
    name,
    task_count: 0,
    created_at: "2026-11-21T08:00:00Z",
    updated_at: "2026-11-21T08:00:00Z",
    ...extra,
  };
}

function template(id: number, name: string, extra: Record<string, unknown> = {}) {
  return {
    id,
    name,
    description: `描述${id}`,
    goal: `目标${id}`,
    remark: "",
    category_id: null,
    intercept_rules: [],
    worker_count: 0,
    created_at: "2026-11-21T08:00:00Z",
    updated_at: "2026-11-21T08:00:00Z",
    ...extra,
  };
}

beforeEach(() => {
  vi.stubGlobal("fetch", fetchMock);
  fetchMock.mockReset();
  useTasksStore.setState({
    tasks: [],
    loading: false,
    error: null,
    statusFilter: "all",
    categories: [],
    categoriesLoading: false,
    templates: [],
    page: 1,
    limit: 20,
    total: 0,
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("useTasksStore.loadCategories", () => {
  it("GET /api/task-categories → snake_case 映射为 camelCase", async () => {
    fetchMock.mockResolvedValue(jsonResponse(200, { categories: [category(1, "web", { task_count: 3 })] }));
    await useTasksStore.getState().loadCategories();
    const s = useTasksStore.getState();
    expect(s.categories).toEqual([
      { id: 1, name: "web", taskCount: 3, createdAt: "2026-11-21T08:00:00Z", updatedAt: "2026-11-21T08:00:00Z" },
    ]);
  });

  it("失败 → error 且 loading 复位", async () => {
    fetchMock.mockResolvedValue(jsonResponse(500, { error: "boom", code: "internal" }));
    await useTasksStore.getState().loadCategories();
    expect(useTasksStore.getState().error).toBeTruthy();
    expect(useTasksStore.getState().categoriesLoading).toBe(false);
  });
});

describe("useTasksStore.createCategory", () => {
  it("POST /api/task-categories {name} → 201 后追加进列表", async () => {
    fetchMock.mockImplementation((input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.endsWith("/api/task-categories") && init?.method === "POST") {
        expect(JSON.parse(String(init.body))).toEqual({ name: "内网横向" });
        return Promise.resolve(jsonResponse(201, category(2, "内网横向")));
      }
      return Promise.resolve(jsonResponse(200, { categories: [category(1, "web")] }));
    });
    useTasksStore.setState({ categories: [{ id: 1, name: "web", taskCount: 0, createdAt: "c", updatedAt: "u" }] });
    const created = await useTasksStore.getState().createCategory("内网横向");
    expect(created?.id).toBe(2);
    expect(useTasksStore.getState().categories.map((c) => c.name)).toEqual(["web", "内网横向"]);
  });

  it("重名冲突 409 → error 且返回 null", async () => {
    fetchMock.mockImplementation(() => Promise.resolve(jsonResponse(409, { error: "分类名称已存在", code: "conflict" })));
    const created = await useTasksStore.getState().createCategory("web");
    expect(created).toBeNull();
    expect(useTasksStore.getState().error).toBe("分类名称已存在");
  });
});

describe("useTasksStore.renameCategory / deleteCategory", () => {
  it("PATCH /api/task-categories/{id} {name} → 列表内更新", async () => {
    fetchMock.mockImplementation((input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.endsWith("/api/task-categories/1") && init?.method === "PATCH") {
        expect(JSON.parse(String(init.body))).toEqual({ name: "web 改" });
        return Promise.resolve(jsonResponse(200, category(1, "web 改")));
      }
      return Promise.reject(new TypeError("unexpected " + url));
    });
    useTasksStore.setState({ categories: [{ id: 1, name: "web", taskCount: 0, createdAt: "c", updatedAt: "u" }] });
    const ok = await useTasksStore.getState().renameCategory(1, "web 改");
    expect(ok).toBe(true);
    expect(useTasksStore.getState().categories[0]?.name).toBe("web 改");
  });

  it("DELETE /api/task-categories/{id} → 列表移除", async () => {
    fetchMock.mockImplementation((input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.endsWith("/api/task-categories/2") && init?.method === "DELETE") {
        return Promise.resolve(jsonResponse(200, { deleted: 2 }));
      }
      return Promise.reject(new TypeError("unexpected " + url));
    });
    useTasksStore.setState({
      categories: [
        { id: 1, name: "web", taskCount: 0, createdAt: "c", updatedAt: "u" },
        { id: 2, name: "pwn", taskCount: 0, createdAt: "c", updatedAt: "u" },
      ],
    });
    const ok = await useTasksStore.getState().deleteCategory(2);
    expect(ok).toBe(true);
    expect(useTasksStore.getState().categories.map((c) => c.id)).toEqual([1]);
  });
});

describe("useTasksStore.moveTaskToCategory", () => {
  it.each([
    [3 as number | null, 3],
    [null as number | null, null],
  ])("POST /api/tasks/category/batch {task_ids, category_id: %s}", async (categoryId, expected) => {
    fetchMock.mockImplementation((input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.endsWith("/api/tasks/category/batch")) {
        expect(init?.method).toBe("POST");
        expect(JSON.parse(String(init?.body))).toEqual({ task_ids: ["t1"], category_id: expected });
        return Promise.resolve(
          jsonResponse(200, { items: [{ id: "t1", ok: true }], category: categoryId ? category(3, "内网") : null }),
        );
      }
      return Promise.reject(new TypeError("unexpected " + url));
    });
    const ok = await useTasksStore.getState().moveTaskToCategory("t1", categoryId);
    expect(ok).toBe(true);
  });

  it("失败 → error 且返回 false", async () => {
    // server 上限 db.MaxTaskCategoryBatchSize=100(db/task_categories.go:17)
    fetchMock.mockImplementation(() =>
      Promise.resolve(jsonResponse(400, { error: "task_ids 数量必须为 1-100", code: "bad_request" })),
    );
    const ok = await useTasksStore.getState().moveTaskToCategory("t1", 3);
    expect(ok).toBe(false);
    expect(useTasksStore.getState().error).toBe("task_ids 数量必须为 1-100");
  });
});

describe("useTasksStore.loadTemplates", () => {
  it("GET /api/task-templates → snake_case 映射为 camelCase", async () => {
    fetchMock.mockResolvedValue(
      jsonResponse(200, { templates: [template(1, "CTF 常规", { category_id: 3, worker_count: 4 })] }),
    );
    await useTasksStore.getState().loadTemplates();
    expect(useTasksStore.getState().templates).toEqual([
      {
        id: 1,
        name: "CTF 常规",
        description: "描述1",
        goal: "目标1",
        remark: "",
        categoryId: 3,
        interceptRules: [],
        workerCount: 4,
        createdAt: "2026-11-21T08:00:00Z",
        updatedAt: "2026-11-21T08:00:00Z",
      },
    ]);
  });
});
