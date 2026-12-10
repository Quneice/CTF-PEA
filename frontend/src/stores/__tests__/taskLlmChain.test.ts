import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { moveChainEntry, removeChainEntry, useTaskLlmChainStore } from "../useTaskLlmChainStore";

// 任务级 LLM profile 链编辑域测试(Ruling-14 补微任务)。
// 契约(已 grep server 核实):
// - 初始链:GET /api/tasks/{id} → TaskDTO.llm_profile_ids(server/dto.go:64,[]int64,空链=[])
// - 保存:PUT /api/tasks/{id}/llm(server/server.go:910 → updateTaskLLMProfiles)
//   body {llm_profile_ids: number[]};空链=显式 [](db.ReplaceTaskLLMProfiles 空列表
//   清空 task_llm_profiles 恢复 agent-binding/global 兜底,db/task_context.go:402-407)
// - 成功响应 {id, llm_profile_ids, active_llm_profile_id, llm_failover_state, ...}

function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}

const fetchMock = vi.fn<typeof fetch>();

beforeEach(() => {
  vi.stubGlobal("fetch", fetchMock);
  fetchMock.mockReset();
  useTaskLlmChainStore.getState().close();
});

afterEach(() => {
  vi.unstubAllGlobals();
});

function putLlm(taskId: string, confirmedIds: number[], status = 200): void {
  fetchMock.mockImplementation((input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const method = init?.method ?? "GET";
    if (method === "PUT" && url === `/api/tasks/${taskId}/llm`) {
      return Promise.resolve(
        jsonResponse(status, status === 200 ? { id: taskId, llm_profile_ids: confirmedIds } : { error: "llm_profile_ids 无效", message: "LLM 配置 id 无效或重复" }),
      );
    }
    return Promise.reject(new TypeError("unexpected " + method + " " + url));
  });
}

describe("useTaskLlmChainStore(loadChain 初始值映射)", () => {
  it("GET /api/tasks/{id} 的 llm_profile_ids 映射为 llmChain", async () => {
    fetchMock.mockImplementation((input: RequestInfo | URL) => {
      const url = String(input);
      if (url === "/api/tasks/7") {
        return Promise.resolve(jsonResponse(200, { id: "7", name: "任务", llm_profile_ids: [4, 9, 2] }));
      }
      return Promise.reject(new TypeError("unexpected " + url));
    });
    await useTaskLlmChainStore.getState().loadChain("7");
    const s = useTaskLlmChainStore.getState();
    expect(s.taskId).toBe("7");
    expect(s.llmChain).toEqual([4, 9, 2]);
    expect(s.loading).toBe(false);
    expect(s.error).toBeNull();
  });

  it("响应缺 llm_profile_ids(空链任务)→ llmChain=[]", async () => {
    fetchMock.mockImplementation((input: RequestInfo | URL) => {
      const url = String(input);
      if (url === "/api/tasks/8") {
        // server TaskDTO 空链序列化为 [];兼容缺字段/null 都归一为 []
        return Promise.resolve(jsonResponse(200, { id: "8", name: "任务", llm_profile_ids: [] }));
      }
      return Promise.reject(new TypeError("unexpected " + url));
    });
    await useTaskLlmChainStore.getState().loadChain("8");
    expect(useTaskLlmChainStore.getState().llmChain).toEqual([]);
  });

  it("过期响应守卫:先发慢的 loadChain(7) 再切 8,7 的迟到响应不覆盖 8(沿 store 先例)", async () => {
    let release7: (() => void) | null = null;
    const gate7 = new Promise<Response>((resolve) => {
      release7 = () => resolve(jsonResponse(200, { id: "7", llm_profile_ids: [4] }));
    });
    fetchMock.mockImplementation((input: RequestInfo | URL) => {
      const url = String(input);
      if (url === "/api/tasks/7") return gate7;
      if (url === "/api/tasks/8") {
        return Promise.resolve(jsonResponse(200, { id: "8", llm_profile_ids: [9] }));
      }
      return Promise.reject(new TypeError("unexpected " + url));
    });
    const p7 = useTaskLlmChainStore.getState().loadChain("7");
    await useTaskLlmChainStore.getState().loadChain("8");
    expect(useTaskLlmChainStore.getState().llmChain).toEqual([9]);
    release7!();
    await p7;
    expect(useTaskLlmChainStore.getState().taskId).toBe("8");
    expect(useTaskLlmChainStore.getState().llmChain).toEqual([9]);
  });

  it("加载失败:置 error 不抛出,loading 复位", async () => {
    fetchMock.mockImplementation(() => Promise.resolve(jsonResponse(404, { error: "task not found" })));
    await useTaskLlmChainStore.getState().loadChain("404");
    const s = useTaskLlmChainStore.getState();
    expect(s.loading).toBe(false);
    expect(s.error).toBeTruthy();
    expect(s.llmChain).toEqual([]);
  });
});

describe("useTaskLlmChainStore(saveChain PUT body)", () => {
  it("PUT /api/tasks/{id}/llm body {llm_profile_ids};成功后以 server 确认值落链", async () => {
    fetchMock.mockImplementation((input: RequestInfo | URL) => {
      const url = String(input);
      if (url === "/api/tasks/7") return Promise.resolve(jsonResponse(200, { id: "7", llm_profile_ids: [4, 9] }));
      return Promise.reject(new TypeError("unexpected GET " + url));
    });
    await useTaskLlmChainStore.getState().loadChain("7");
    putLlm("7", [9, 4]);

    const ok = await useTaskLlmChainStore.getState().saveChain([9, 4]);
    expect(ok).toBe(true);
    const put = fetchMock.mock.calls.find(([u, init]) => String(u) === "/api/tasks/7/llm" && init?.method === "PUT");
    expect(put).toBeTruthy();
    expect(JSON.parse(String(put![1]?.body))).toEqual({ llm_profile_ids: [9, 4] });
    // 成功后链取 server 响应的 llm_profile_ids(服务端确认,防本地/服务端漂移)
    expect(useTaskLlmChainStore.getState().llmChain).toEqual([9, 4]);
    expect(useTaskLlmChainStore.getState().saving).toBe(false);
    expect(useTaskLlmChainStore.getState().error).toBeNull();
  });

  it("空链形态:saveChain([]) 发显式 {llm_profile_ids: []}(非省略字段)", async () => {
    fetchMock.mockImplementation((input: RequestInfo | URL) => {
      const url = String(input);
      if (url === "/api/tasks/7") return Promise.resolve(jsonResponse(200, { id: "7", llm_profile_ids: [4] }));
      return Promise.reject(new TypeError("unexpected GET " + url));
    });
    await useTaskLlmChainStore.getState().loadChain("7");
    putLlm("7", []);

    const ok = await useTaskLlmChainStore.getState().saveChain([]);
    expect(ok).toBe(true);
    const put = fetchMock.mock.calls.find(([u, init]) => String(u) === "/api/tasks/7/llm" && init?.method === "PUT");
    const body = JSON.parse(String(put![1]?.body)) as Record<string, unknown>;
    expect(body).toEqual({ llm_profile_ids: [] });
    expect(Array.isArray(body.llm_profile_ids)).toBe(true);
    expect(useTaskLlmChainStore.getState().llmChain).toEqual([]);
  });

  it("400 失败:返回 false + 置 error,本地链保持原值", async () => {
    fetchMock.mockImplementation((input: RequestInfo | URL) => {
      const url = String(input);
      if (url === "/api/tasks/7") return Promise.resolve(jsonResponse(200, { id: "7", llm_profile_ids: [4] }));
      return Promise.reject(new TypeError("unexpected GET " + url));
    });
    await useTaskLlmChainStore.getState().loadChain("7");
    putLlm("7", [], 400);

    const ok = await useTaskLlmChainStore.getState().saveChain([4, 4]);
    expect(ok).toBe(false);
    expect(useTaskLlmChainStore.getState().error).toBeTruthy();
    expect(useTaskLlmChainStore.getState().llmChain).toEqual([4]);
    expect(useTaskLlmChainStore.getState().saving).toBe(false);
  });

  it("未 loadChain(无 taskId)时 saveChain 直接 false,不发请求", async () => {
    const ok = await useTaskLlmChainStore.getState().saveChain([4]);
    expect(ok).toBe(false);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("过期守卫:A 保存在途切到 B,A 的 PUT 响应不落 B 的链且返回 false", async () => {
    let releasePut: (() => void) | null = null;
    const gatePut = new Promise<Response>((resolve) => {
      releasePut = () => resolve(jsonResponse(200, { id: "7", llm_profile_ids: [9] }));
    });
    fetchMock.mockImplementation((input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = init?.method ?? "GET";
      if (method === "GET" && url === "/api/tasks/7") {
        return Promise.resolve(jsonResponse(200, { id: "7", llm_profile_ids: [4] }));
      }
      if (method === "GET" && url === "/api/tasks/8") {
        return Promise.resolve(jsonResponse(200, { id: "8", llm_profile_ids: [2] }));
      }
      if (method === "PUT" && url === "/api/tasks/7/llm") return gatePut;
      return Promise.reject(new TypeError("unexpected " + method + " " + url));
    });
    await useTaskLlmChainStore.getState().loadChain("7");
    const saving = useTaskLlmChainStore.getState().saveChain([4]);
    // 切任务(同卡卸载/挂载时序:close() → loadChain(B))
    useTaskLlmChainStore.getState().close();
    await useTaskLlmChainStore.getState().loadChain("8");
    releasePut!();
    const ok = await saving;
    expect(ok).toBe(false);
    const s = useTaskLlmChainStore.getState();
    expect(s.taskId).toBe("8");
    // B 的链不被 A 的 server 确认值 [9] 污染
    expect(s.llmChain).toEqual([2]);
    expect(s.saving).toBe(false);
  });
});

describe("本地链变更语义(重排/移除)", () => {
  it("moveChainEntry 上移/下移生成新数组,不变异原数组", () => {
    const src = [4, 9, 2];
    expect(moveChainEntry(src, 0, 1)).toEqual([9, 4, 2]); // 链首下移
    expect(moveChainEntry(src, 1, -1)).toEqual([9, 4, 2]); // 与上一档互换
    expect(moveChainEntry(src, 2, -1)).toEqual([4, 2, 9]);
    expect(src).toEqual([4, 9, 2]);
  });

  it("moveChainEntry 越界返回原引用(无操作)", () => {
    const src = [4, 9];
    expect(moveChainEntry(src, 0, -1)).toBe(src);
    expect(moveChainEntry(src, 1, 1)).toBe(src);
    expect(moveChainEntry(src, -1, 1)).toBe(src);
    expect(moveChainEntry(src, 5, -1)).toBe(src);
  });

  it("removeChainEntry 移除指定 id,不变异原数组;不存在的 id 返回原引用", () => {
    const src = [4, 9, 2];
    expect(removeChainEntry(src, 9)).toEqual([4, 2]);
    expect(src).toEqual([4, 9, 2]);
    expect(removeChainEntry(src, 99)).toBe(src);
  });

  it("本地变更链路:loadChain → 移除+重排 → saveChain body 反映编辑后的链", async () => {
    fetchMock.mockImplementation((input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = init?.method ?? "GET";
      if (method === "GET" && url === "/api/tasks/7") {
        return Promise.resolve(jsonResponse(200, { id: "7", llm_profile_ids: [4, 9, 2] }));
      }
      if (method === "PUT" && url === "/api/tasks/7/llm") {
        return Promise.resolve(jsonResponse(200, { id: "7", llm_profile_ids: [2, 4] }));
      }
      return Promise.reject(new TypeError("unexpected " + method + " " + url));
    });
    const store = useTaskLlmChainStore.getState();
    await store.loadChain("7");
    // 编辑:移除 9,再把 2 提到链首
    const afterRemove = removeChainEntry(useTaskLlmChainStore.getState().llmChain, 9);
    const edited = moveChainEntry(afterRemove, 1, -1);
    expect(edited).toEqual([2, 4]);
    const ok = await useTaskLlmChainStore.getState().saveChain(edited);
    expect(ok).toBe(true);
    const put = fetchMock.mock.calls.find(([, init]) => init?.method === "PUT");
    expect(JSON.parse(String(put![1]?.body))).toEqual({ llm_profile_ids: [2, 4] });
  });
});
