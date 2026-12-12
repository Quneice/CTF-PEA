// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import ChatPage from "../ChatPage";
import { setApiBase, setApiToken } from "@/lib/api";
import { useChatStore } from "@/stores/useChatStore";
import { useTasksStore } from "@/stores/useTasksStore";

// 发送门禁契约（2026-12-11 设计）：
// - 草稿态/会话态未绑定任务 → 点发送出现「发送前绑定任务」弹窗，不创建会话、不发消息
// - 弹窗内选任务并确认 → 先绑定（草稿态随创建请求带 task_id；会话态 PATCH），再发送
// - 取消 → 不绑定、不发送，输入保留
// - 已绑定会话 → 不弹窗，直接发送
// - 绑定失败 → 弹窗保持并提示，不发消息

const BASE = "http://127.0.0.1:18787";
const T = "2026-12-11T00:00:00Z";

interface Call {
  url: string;
  method: string;
  body: Record<string, unknown> | undefined;
}

function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}

/** 会话行，镜像 server conversations 路由的完整返回结构。 */
function conv(id: number, over: Record<string, unknown> = {}) {
  return {
    id,
    agent_key: "auto",
    title: `对话 ${id}`,
    task_id: null,
    llm_profile_id: null,
    pinned_at: null,
    created_at: T,
    updated_at: T,
    ...over,
  };
}

/** 任务行，镜像 server TaskDTO 的完整返回结构。 */
function task(id: string, over: Record<string, unknown> = {}) {
  return {
    id,
    exploration_id: 100 + Number(id),
    name: `任务${id}`,
    remark: "",
    description: `任务${id}描述`,
    goal: `任务${id}目标`,
    status: "running",
    created_at: T,
    created_unix: 1765411200,
    completed_at: "",
    completed_unix: 0,
    last_activity_unix: 1765411200,
    run_seconds: 0,
    active_run_seconds: 0,
    run_segment_started_unix: 0,
    paused: false,
    queued: false,
    tokens: { input: 0, output: 0, cache_read: 0, cache_write: 0, total: 0 },
    goals_total: 1,
    goals_met: 0,
    in_flight: 0,
    findings: { critical: 0, high: 0, medium: 0, low: 0 },
    llm_profile_ids: [],
    llm_failover_state: "",
    source_task_ids: [],
    company_ids: [],
    coverage_enabled: false,
    share_global_assets: false,
    ...over,
  };
}

function wire(opts: { tasks?: unknown[]; conversations?: unknown[]; patchStatus?: number } = {}) {
  const calls: Call[] = [];
  const fetchMock = vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const method = (init?.method ?? "GET").toUpperCase();
    let body: Record<string, unknown> | undefined;
    if (typeof init?.body === "string") {
      try {
        body = JSON.parse(init.body) as Record<string, unknown>;
      } catch {
        body = undefined;
      }
    }
    calls.push({ url, method, body });

    if (url.endsWith("/api/agents")) {
      return Promise.resolve(
        jsonResponse(200, {
          agents: [
            { id: "1", key: "auto", name: "Auto", role: "assistant", builtin: true, enabled: true, description: "" },
          ],
        }),
      );
    }
    if (url.endsWith("/api/llm/profiles")) return Promise.resolve(jsonResponse(200, { profiles: [] }));
    if (url.includes("/api/tasks")) {
      return Promise.resolve(jsonResponse(200, { tasks: opts.tasks ?? [], active: "" }));
    }
    if (/\/api\/conversations\/\d+\/task$/.test(url) && method === "PATCH") {
      if (opts.patchStatus) return Promise.resolve(jsonResponse(opts.patchStatus, { error: "绑定失败" }));
      const id = Number(url.match(/conversations\/(\d+)\/task/)![1]);
      return Promise.resolve(jsonResponse(200, conv(id, { task_id: body?.task_id ?? null })));
    }
    if (/\/api\/conversations\/\d+\/messages/.test(url)) {
      if (method === "POST") return Promise.resolve(jsonResponse(202, {}));
      return Promise.resolve(jsonResponse(200, { items: [], cursor: 0, running: false, hasMore: false }));
    }
    if (url.endsWith("/api/conversations") && method === "POST") {
      return Promise.resolve(
        jsonResponse(200, conv(11, { agent_key: body?.agent_key, task_id: body?.task_id ?? null })),
      );
    }
    if (url.endsWith("/api/conversations") && method === "GET") {
      return Promise.resolve(jsonResponse(200, { conversations: opts.conversations ?? [] }));
    }
    if (url.includes("/api/llm/inflight")) return Promise.resolve(jsonResponse(200, { calls: [] }));
    return Promise.resolve(jsonResponse(200, {}));
  });
  vi.stubGlobal("fetch", fetchMock);
  return { fetchMock, calls };
}

function renderChat(url = "/chat") {
  return render(
    <MemoryRouter initialEntries={[url]}>
      <ChatPage />
    </MemoryRouter>,
  );
}

function editor() {
  return document.querySelector<HTMLTextAreaElement>("textarea")!;
}

async function clickSend(text: string) {
  const input = await waitFor(() => {
    const el = editor();
    expect(el, "找不到聊天输入框").toBeTruthy();
    return el;
  });
  fireEvent.change(input, { target: { value: text } });
  // 等 agent 列表落地：草稿态 draftAgent 置空时发送键禁用
  await waitFor(() => expect((screen.getByTitle("发送") as HTMLButtonElement).disabled).toBe(false));
  fireEvent.click(screen.getByTitle("发送"));
}

async function pickTask(id = "7") {
  const select = await waitFor(() => {
    const el = screen.getByLabelText("选择要绑定的任务") as HTMLSelectElement;
    expect(el.disabled).toBe(false);
    return el;
  });
  fireEvent.change(select, { target: { value: id } });
}

function posts(calls: Call[], path: string) {
  return calls.filter((c) => c.method === "POST" && c.url.endsWith(path));
}

function patchCalls(calls: Call[]) {
  return calls.filter((c) => c.method === "PATCH" && /\/api\/conversations\/\d+\/task$/.test(c.url));
}

describe("ChatPage 发送前强制绑定任务", () => {
  beforeEach(() => {
    setApiBase(BASE);
    setApiToken("t");
    Object.defineProperty(Element.prototype, "scrollIntoView", { value: vi.fn(), configurable: true });
    useChatStore.getState().closeActive();
    useChatStore.setState({
      conversations: [],
      messages: [],
      running: false,
      sending: false,
      uploading: false,
      pendingAttachments: [],
      error: null,
    });
    useTasksStore.setState({ tasks: [], loading: false, error: null, page: 1, limit: 20, statusFilter: "all" });
  });
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it("草稿态未绑定任务时发送：出现绑定弹窗，且不创建会话、不发消息", async () => {
    const { calls } = wire({ tasks: [task("7")] });
    renderChat();
    await clickSend("记录一条事实");

    expect(await screen.findByText("发送前绑定任务")).toBeTruthy();
    expect((screen.getByLabelText("选择要绑定的任务") as HTMLSelectElement).value).toBe("");
    expect(posts(calls, "/api/conversations")).toHaveLength(0);
    expect(calls.some((c) => c.method === "POST" && /\/messages$/.test(c.url))).toBe(false);
  });

  it("草稿态弹窗选任务并确认：创建请求带 task_id，随后发送消息", async () => {
    const { calls } = wire({ tasks: [task("7")] });
    renderChat();
    await clickSend("记录一条事实");

    await pickTask();
    fireEvent.click(screen.getByRole("button", { name: "绑定并发送" }));

    const creates = await waitFor(() => {
      const got = posts(calls, "/api/conversations");
      expect(got).toHaveLength(1);
      return got;
    });
    expect(creates[0]!.body?.task_id).toBe(7);

    const messages = await waitFor(() => {
      const got = calls.filter((c) => c.method === "POST" && /\/api\/conversations\/11\/messages$/.test(c.url));
      expect(got).toHaveLength(1);
      return got;
    });
    expect(messages[0]!.body?.message).toBe("记录一条事实");
    expect(calls.indexOf(creates[0]!)).toBeLessThan(calls.indexOf(messages[0]!));
    await waitFor(() => expect(editor().value).toBe(""));
  });

  it("会话态未绑定：确认后先 PATCH 绑定，再发送消息", async () => {
    const { calls } = wire({
      tasks: [task("7")],
      conversations: [conv(5, { title: "旧会话" })],
    });
    renderChat("/chat?c=5");
    expect(await screen.findByText(/向 Auto 发送消息开始对话/)).toBeTruthy();

    await clickSend("继续测试");
    expect(await screen.findByText("发送前绑定任务")).toBeTruthy();

    await pickTask();
    fireEvent.click(screen.getByRole("button", { name: "绑定并发送" }));

    const patches = await waitFor(() => {
      const got = patchCalls(calls);
      expect(got).toHaveLength(1);
      return got;
    });
    expect(patches[0]!.url).toContain("/api/conversations/5/task");
    expect(patches[0]!.body?.task_id).toBe(7);

    const messages = await waitFor(() => {
      const got = calls.filter((c) => c.method === "POST" && /\/api\/conversations\/5\/messages$/.test(c.url));
      expect(got).toHaveLength(1);
      return got;
    });
    expect(calls.indexOf(patches[0]!)).toBeLessThan(calls.indexOf(messages[0]!));
  });

  it("取消绑定：不绑定、不发送，输入保留", async () => {
    const { calls } = wire({ tasks: [task("7")] });
    renderChat();
    await clickSend("这条别丢");

    await screen.findByText("发送前绑定任务");
    fireEvent.click(screen.getByRole("button", { name: "取消" }));

    await waitFor(() => expect(screen.queryByText("发送前绑定任务")).toBeNull());
    expect(patchCalls(calls)).toHaveLength(0);
    expect(posts(calls, "/api/conversations")).toHaveLength(0);
    expect(calls.some((c) => c.method === "POST" && /\/messages$/.test(c.url))).toBe(false);
    expect(editor().value).toBe("这条别丢");
  });

  it("已绑定任务的会话直接发送，不弹窗", async () => {
    const { calls } = wire({
      tasks: [task("7")],
      conversations: [conv(5, { title: "已绑定会话", task_id: 7 })],
    });
    renderChat("/chat?c=5");
    expect(await screen.findByText(/向 Auto 发送消息开始对话/)).toBeTruthy();

    await clickSend("直接发送");
    await waitFor(() => {
      const got = calls.filter((c) => c.method === "POST" && /\/api\/conversations\/5\/messages$/.test(c.url));
      expect(got).toHaveLength(1);
    });
    expect(screen.queryByText("发送前绑定任务")).toBeNull();
  });

  it("没有任何任务可选时：提示先创建任务，确认键禁用", async () => {
    wire({ tasks: [] });
    renderChat();
    await clickSend("无任务可绑");

    expect(await screen.findByText("发送前绑定任务")).toBeTruthy();
    expect(screen.getByText(/暂无可绑定任务/)).toBeTruthy();
    expect((screen.getByRole("button", { name: "绑定并发送" }) as HTMLButtonElement).disabled).toBe(true);
  });

  it("绑定失败：弹窗保持并提示，不发送消息", async () => {
    const { calls } = wire({
      tasks: [task("7")],
      conversations: [conv(5, { title: "旧会话" })],
      patchStatus: 500,
    });
    renderChat("/chat?c=5");
    expect(await screen.findByText(/向 Auto 发送消息开始对话/)).toBeTruthy();

    await clickSend("绑定会失败");
    await screen.findByText("发送前绑定任务");
    await pickTask();
    fireEvent.click(screen.getByRole("button", { name: "绑定并发送" }));

    expect(await screen.findByText(/绑定任务失败/)).toBeTruthy();
    expect(screen.getByText("发送前绑定任务")).toBeTruthy();
    expect(calls.some((c) => c.method === "POST" && /\/messages$/.test(c.url))).toBe(false);
  });
});
