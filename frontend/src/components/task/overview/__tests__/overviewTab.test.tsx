// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import OverviewTab from "../OverviewTab";
import { useTaskDetailStore, type TaskOverview } from "@/stores/useTaskDetailStore";
import { useTaskLlmChainStore } from "@/stores/useTaskLlmChainStore";
import { useTaskOverviewStore } from "@/stores/useTaskOverviewStore";

// 总览 tab 冒烟(代替 wails dev 手工冒烟):编辑目标/约束/范围、重跑一条意图的 UI 接线。
// 红线指标卡(目标达成等)由外壳测试 pages/__tests__/taskDetailTabs.test.tsx 锚定。

function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}

const fetchMock = vi.fn<typeof fetch>();

const OVERVIEW: TaskOverview = {
  id: "t1",
  name: "冒烟任务",
  description: "描述",
  goal: "拿到后台权限",
  remark: "",
  status: "running",
  paused: false,
  goalsTotal: 3,
  goalsMet: 1,
  inFlight: 0,
  findings: { critical: 0, high: 2, medium: 1, low: 0 },
  findingsTotal: 3,
  tokens: { input: 5, output: 6 },
  createdAt: "2026-11-22T08:00:00Z",
};

beforeEach(() => {
  vi.stubGlobal("fetch", fetchMock);
  fetchMock.mockReset();
  useTaskDetailStore.setState({ taskId: "t1", overview: OVERVIEW, sessions: [], currentSession: 0, findings: [], loading: false, error: null });
  useTaskOverviewStore.getState().close();
  useTaskLlmChainStore.getState().close();
  fetchMock.mockImplementation((input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const method = init?.method ?? "GET";
    // LlmChainCard(Ruling-14):链初值 GET /api/tasks/t1 的 llm_profile_ids + profiles 复用装载
    if (method === "GET" && url === "/api/tasks/t1") {
      return Promise.resolve(jsonResponse(200, { id: "t1", name: "冒烟任务", llm_profile_ids: [4, 9] }));
    }
    if (method === "GET" && url === "/api/llm/profiles") {
      return Promise.resolve(
        jsonResponse(200, {
          profiles: [
            { id: "4", name: "任务主档", format: "openai", model: "gpt-test", streaming: true, is_default: false },
            { id: "9", name: "备份配置", format: "openai", model: "gpt-bak", streaming: false, is_default: false },
          ],
        }),
      );
    }
    if (method === "GET" && url === "/api/tasks/t1/goals") {
      return Promise.resolve(jsonResponse(200, { goals: [{ id: 1, text: "已有目标", state: "open" }] }));
    }
    if (method === "GET" && url === "/api/tasks/t1/constraints") {
      return Promise.resolve(jsonResponse(200, { constraints: [] }));
    }
    if (method === "GET" && url === "/api/tasks/t1/scope") {
      return Promise.resolve(jsonResponse(200, { scope: [{ id: 5, task_id: "t1", kind: "root_domain", domain: "example.com", source: "manual" }] }));
    }
    if (method === "GET" && url === "/api/exploration/intents?task=t1&limit=300") {
      return Promise.resolve(
        jsonResponse(200, [{ id: 9, payload: '{"summary":"爆破登录口"}', state: "blocked", origin: "planner", ts: "2026-11-22T10:00:00Z" }]),
      );
    }
    if (method === "GET" && url === "/api/llm/records/by-model?task=t1") {
      return Promise.resolve(jsonResponse(200, { models: [{ model: "gpt-test", calls: 2, input_tokens: 300, output_tokens: 400, cache_read_tokens: 100, cache_write_tokens: 0 }] }));
    }
    if (method === "GET" && url === "/api/tasks/t1/llm/resolution") {
      return Promise.resolve(jsonResponse(200, { mainagent: { name: "主配置", model: "gpt-test", source: "task_chain", available: true } }));
    }
    if (method === "POST" && url === "/api/tasks/t1/goals") {
      return Promise.resolve(jsonResponse(200, { id: 2, text: "新目标", state: "open" }));
    }
    if (method === "POST" && url === "/api/tasks/t1/constraints") {
      return Promise.resolve(jsonResponse(200, { id: 6, kind: "allow", text: "只许 GET" }));
    }
    if (method === "POST" && url === "/api/tasks/t1/scope") {
      return Promise.resolve(jsonResponse(200, { id: 30, task_id: "t1", kind: "root_domain" }));
    }
    if (method === "POST" && url === "/api/tasks/t1/intents/9/rerun") {
      return Promise.resolve(jsonResponse(200, { id: "t1", reopened: 9, queued: true }));
    }
    if (method === "PATCH" && url === "/api/tasks/t1") {
      return Promise.resolve(jsonResponse(200, { id: "t1" }));
    }
    return Promise.reject(new TypeError("unexpected " + method + " " + url));
  });
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("OverviewTab(总览增强冒烟)", () => {
  it("挂载六张管理卡与 token 表,红线指标卡仍在", async () => {
    render(<OverviewTab taskId="t1" />);
    expect(screen.getByText("目标达成")).toBeTruthy();
    expect(await screen.findByText("目标管理")).toBeTruthy();
    expect(screen.getByText("操作约束")).toBeTruthy();
    expect(screen.getByText("测试范围")).toBeTruthy();
    expect(screen.getByText("LLM 配置链")).toBeTruthy();
    expect(screen.getByText("Token 用量(按模型)")).toBeTruthy();
    expect(screen.getByText("意图")).toBeTruthy();
    // 数据落地:目标列表 / 范围行 / 意图行 / token 明细(gpt-test 同时出现在明细行与解析行)
    expect(await screen.findByText("已有目标")).toBeTruthy();
    expect(screen.getByText("example.com")).toBeTruthy();
    expect(screen.getByText("爆破登录口")).toBeTruthy();
    expect(screen.getAllByText("gpt-test").length).toBeGreaterThanOrEqual(1);
    // 主配置同时出现在 token 表解析行与链卡的当前解析行(两处复用 T6 映射)
    expect(screen.getAllByText("主配置").length).toBeGreaterThanOrEqual(1);
    // LLM 链卡:GET /api/tasks/t1 的 llm_profile_ids=[4,9] 落两档,第一档「初始生效」
    expect(await screen.findByText("任务主档")).toBeTruthy();
    expect(screen.getByText("备份配置")).toBeTruthy();
    expect(screen.getByText("初始生效")).toBeTruthy();
    expect(screen.getByText("备份 1")).toBeTruthy();
  });


  it("切换共享全局资产 → PATCH /api/tasks/t1", async () => {
    render(<OverviewTab taskId="t1" />);
    await screen.findByText("已有目标");
    fireEvent.click(screen.getByLabelText("共享全局资产"));
    await waitFor(() => {
      expect(fetchMock.mock.calls.some(([u, init]) =>
        String(u) === "/api/tasks/t1" && init?.method === "PATCH" && String(init?.body).includes("share_global_assets"),
      )).toBe(true);
    });
  });

  it("新增目标:输入 + 点击 → POST /goals body {text,vulnclass}", async () => {
    render(<OverviewTab taskId="t1" />);
    await screen.findByText("已有目标");
    fireEvent.change(screen.getByPlaceholderText("新增目标:最终要拿到的可核验结果"), { target: { value: "新目标" } });
    fireEvent.click(screen.getByRole("button", { name: "新增目标" }));
    await waitFor(() => {
      expect(fetchMock.mock.calls.some(([u, init]) => String(u) === "/api/tasks/t1/goals" && init?.method === "POST")).toBe(true);
    });
    const post = fetchMock.mock.calls.find(([u, init]) => String(u) === "/api/tasks/t1/goals" && init?.method === "POST");
    expect(JSON.parse(String(post![1]?.body))).toEqual({ text: "新目标", vulnclass: "" });
  });

  it("新增约束:切「允许」+ 输入 → POST /constraints body {text,kind:allow}", async () => {
    render(<OverviewTab taskId="t1" />);
    await screen.findByText("已有目标");
    fireEvent.change(screen.getByDisplayValue("禁止"), { target: { value: "allow" } });
    fireEvent.change(screen.getByPlaceholderText("例如:不得攻击 192.168.0.0/16 / 允许对 *.example.com 做端口扫描"), {
      target: { value: "只许 GET" },
    });
    fireEvent.click(screen.getByRole("button", { name: "新增约束" }));
    await waitFor(() => {
      expect(fetchMock.mock.calls.some(([u, init]) => String(u) === "/api/tasks/t1/constraints" && init?.method === "POST")).toBe(true);
    });
    const post = fetchMock.mock.calls.find(([u, init]) => String(u) === "/api/tasks/t1/constraints" && init?.method === "POST");
    expect(JSON.parse(String(post![1]?.body))).toEqual({ text: "只许 GET", kind: "allow" });
  });

  it("范围批量导入:粘贴两行 → 逐条 POST(domain→root_domain)", async () => {
    render(<OverviewTab taskId="t1" />);
    await screen.findByText("example.com");
    fireEvent.change(screen.getByPlaceholderText(/每行一条,自动归类/), {
      target: { value: "test.org\n203.0.113.5" },
    });
    fireEvent.click(screen.getByRole("button", { name: "批量导入" }));
    await waitFor(() => {
      const posts = fetchMock.mock.calls.filter(([u, init]) => String(u) === "/api/tasks/t1/scope" && init?.method === "POST");
      expect(posts).toHaveLength(2);
    });
    const posts = fetchMock.mock.calls.filter(([u, init]) => String(u) === "/api/tasks/t1/scope" && init?.method === "POST");
    expect(posts.map(([, init]) => JSON.parse(String(init?.body)))).toEqual([
      { kind: "root_domain", value: "test.org" },
      { kind: "ip", value: "203.0.113.5" },
    ]);
  });

  it("重跑 blocked 意图:点「重跑」→ POST /intents/9/rerun", async () => {
    render(<OverviewTab taskId="t1" />);
    expect(await screen.findByText("爆破登录口")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "重跑" }));
    await waitFor(() => {
      expect(fetchMock.mock.calls.some(([u, init]) => String(u) === "/api/tasks/t1/intents/9/rerun" && init?.method === "POST")).toBe(true);
    });
  });
});
