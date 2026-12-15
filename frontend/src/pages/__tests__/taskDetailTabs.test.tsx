// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter, Route, Routes, useLocation } from "react-router-dom";
import TaskDetailPage from "../TaskDetailPage";
import { TASK_TABS } from "@/components/task/tabRegistry";
import { useTaskDetailStore } from "@/stores/useTaskDetailStore";

function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}

const fetchMock = vi.fn<typeof fetch>();

/** 渲染当前路径到 DOM,断言 ?tab= 同步用。 */
function LocationProbe() {
  const loc = useLocation();
  return <div data-testid="loc">{loc.pathname + loc.search}</div>;
}

function renderDetail(initialUrl: string) {
  return render(
    <MemoryRouter initialEntries={[initialUrl]}>
      <Routes>
        <Route path="/tasks/:id" element={<TaskDetailPage />} />
      </Routes>
      <LocationProbe />
    </MemoryRouter>,
  );
}

beforeEach(() => {
  vi.stubGlobal("fetch", fetchMock);
  fetchMock.mockReset();
  useTaskDetailStore.setState({
    taskId: null,
    overview: null,
    sessions: [],
    currentSession: 0,
    findings: [],
    loading: false,
    error: null,
  });
  fetchMock.mockImplementation((input: RequestInfo | URL) => {
    const url = String(input);
    if (url.endsWith("/api/tasks/7")) {
      return Promise.resolve(
        jsonResponse(200, {
          id: "7",
          name: "外壳任务",
          description: "描述",
          goal: "拿到权限",
          status: "running",
          goals_total: 3,
          goals_met: 1,
          findings: { critical: 0, high: 2, medium: 1, low: 0 },
          tokens: { input_tokens: 5, output_tokens: 6 },
        }),
      );
    }
    if (url.includes("/exploration/main-sessions")) {
      return Promise.resolve(jsonResponse(200, { sessions: [], current: 0 }));
    }
    if (url.includes("/exploration/nodes")) {
      return Promise.resolve(
        jsonResponse(200, { items: [], total: 0, page: 1, size: 20, edges: [], refs: {}, assets: {} }),
      );
    }
    if (url.includes("/api/report")) {
      return Promise.resolve(new Response("# 渗透测试报告\n\n## 关键发现", { status: 200 }));
    }
    return Promise.resolve(jsonResponse(200, []));
  });
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("tabRegistry(16 tab 注册表)", () => {
  it("16 个 key 且顺序与上游一致", () => {
    expect(TASK_TABS.map((t) => t.key)).toEqual([
      "sessions",
      "overview",
      "graph",
      "attack-path",
      "broadcast",
      "findings",
      "intelligence",
      "retests",
      "traffic",
      "files",
      "assets",
      "asset-ops",
      "timeline",
      "coverage",
      "intercept",
      "report",
    ]);
    expect(TASK_TABS).toHaveLength(16);
    for (const t of TASK_TABS) expect(t.label).toBeTruthy();
  });

  it("key 唯一(注册表是后续 tab 任务的唯一接线点)", () => {
    const keys = TASK_TABS.map((t) => t.key);
    expect(new Set(keys).size).toBe(keys.length);
  });
});

describe("TaskDetailPage 外壳(?tab= 同步)", () => {
  it("未带 tab → 默认 sessions(空态文案来自迁移后的 SessionsTab)", async () => {
    renderDetail("/tasks/7");
    expect(await screen.findByText("还没有会话分段,发起对话后自动创建。")).toBeTruthy();
    expect(screen.getByText("/tasks/7")).toBeTruthy();
    expect(screen.getByRole("tab", { name: "会话" }).getAttribute("aria-selected")).toBe("true");
  });

  it("?tab=graph → 打开探索链路面板(Task 7 落地,空任务时空态)", async () => {
    renderDetail("/tasks/7?tab=graph");
    expect(await screen.findByText("暂无探索链路")).toBeTruthy();
    expect(screen.getByRole("tab", { name: "探索链路" }).getAttribute("aria-selected")).toBe("true");
    expect(screen.queryByText("还没有会话分段,发起对话后自动创建。")).toBeNull();
  });

  it("?tab=attack-path → 打开攻击路径面板(空任务时空态)", async () => {
    renderDetail("/tasks/7?tab=attack-path");
    expect(await screen.findByText("暂无攻击路径数据")).toBeTruthy();
    expect(screen.getByRole("tab", { name: "攻击路径" }).getAttribute("aria-selected")).toBe("true");
  });

  it("未知 tab 回退 sessions", async () => {
    renderDetail("/tasks/7?tab=bogus");
    expect(await screen.findByText("还没有会话分段,发起对话后自动创建。")).toBeTruthy();
    expect(screen.getByRole("tab", { name: "会话" }).getAttribute("aria-selected")).toBe("true");
  });

  it("?tab=report → 报告 tab:markdown 渲染 + 复制/下载入口,tab 条 16 项齐全", async () => {
    renderDetail("/tasks/7?tab=report");
    expect(await screen.findByRole("tab", { name: "报告" }).then((el) => el.getAttribute("aria-selected"))).toBe(
      "true",
    );
    expect(screen.getAllByRole("tab")).toHaveLength(16);
    expect(await screen.findByText("渗透测试报告(Markdown)")).toBeTruthy();
    expect(await screen.findByText("复制")).toBeTruthy();
    // 终态任务提供「下载 .md」(download=1 attachment);非终态不显示「重新生成」
    expect(screen.getByRole("button", { name: "下载 .md" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "重新生成" })).toBeNull();
    // markdown 原文按标题渲染
    expect(screen.getByText("渗透测试报告")).toBeTruthy();
  });

  it("?tab=retests → 复测 tab:本任务无漏洞时空态引导", async () => {
    renderDetail("/tasks/7?tab=retests");
    expect(await screen.findByText("暂无可复测漏洞")).toBeTruthy();
    expect(screen.getByText("选择漏洞 · 0")).toBeTruthy();
  });

  it("?tab=broadcast → 播报板 tab:直播工具条 + 空态", async () => {
    renderDetail("/tasks/7?tab=broadcast");
    expect(await screen.findByPlaceholderText("搜索内容 / 来源 / 节点 id")).toBeTruthy();
    expect(await screen.findByText("这个任务还没有产生探索节点。")).toBeTruthy();
    expect(screen.getByRole("button", { name: "当前最新在前,点击改为最早在前" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "自动刷新中,点击暂停" })).toBeTruthy();
  });

  it("点击 tab → ?tab= 写回 URL(上行同步)", async () => {
    renderDetail("/tasks/7");
    await screen.findByText("还没有会话分段,发起对话后自动创建。");
    fireEvent.click(screen.getByRole("tab", { name: "总览" }));
    expect(await screen.findByText("目标达成")).toBeTruthy();
    expect(screen.getByTestId("loc").textContent).toBe("/tasks/7?tab=overview");
  });

  it("overview tab:迁移后行为不变(指标卡 + 严重度分级)", async () => {
    renderDetail("/tasks/7?tab=overview");
    expect(await screen.findByText("目标达成")).toBeTruthy();
    expect(screen.getByText("1/3")).toBeTruthy();
    expect(screen.getByText("漏洞总数")).toBeTruthy();
    expect(screen.getByText("3")).toBeTruthy();
    expect(screen.getByText("高危漏洞")).toBeTruthy();
    expect(screen.getByText("2")).toBeTruthy();
    expect(screen.getByText("任务目标:")).toBeTruthy();
    // 目标同时出现在头部摘要行与总览正文,用 getAllByText
    expect(screen.getAllByText("拿到权限").length).toBeGreaterThanOrEqual(1);
  });

  it("头部:返回/标题/状态徽章/对话链接;running → 暂停按钮", async () => {
    renderDetail("/tasks/7");
    expect(await screen.findByText("外壳任务")).toBeTruthy();
    expect(screen.getByText("running")).toBeTruthy();
    // 终审 I-2:对话入口指向任务详情会话 tab(/chat?task= 是 Phase 1 死链)
    expect(screen.getByRole("link", { name: "对话" }).getAttribute("href")).toBe("/tasks/7?tab=sessions");
    expect(screen.getByRole("button", { name: "暂停" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "停止" })).toBeNull(); // server 无任务级停止端点
  });
});
