// @vitest-environment jsdom
// tasksPage.test.tsx — 任务列表「对话」入口(终审 I-2 死链回归):
// Phase 1 的 /chat?task=<id> 已被会话 tab 取代,行内入口必须指向 /tasks/:id?tab=sessions。
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import TasksPage from "../TasksPage";
import { useTasksStore } from "@/stores/useTasksStore";

function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}

const fetchMock = vi.fn<typeof fetch>();

function task(id: string, status: string) {
  return {
    id,
    name: `任务${id}`,
    description: "",
    goal: "拿到 flag",
    status,
    created_at: "2026-11-21T08:00:00Z",
    goals_total: 2,
    goals_met: 1,
    findings: { critical: 0, high: 1, medium: 0, low: 0 },
    tokens: { input_tokens: 10, output_tokens: 20 },
    paused: status === "paused",
  };
}

beforeEach(() => {
  vi.stubGlobal("fetch", fetchMock);
  fetchMock.mockReset();
  useTasksStore.setState({ tasks: [], loading: false, error: null, statusFilter: "all", categories: [] });
  fetchMock.mockImplementation((input: RequestInfo | URL) => {
    const url = String(input);
    if (url.includes("/api/task-categories")) return Promise.resolve(jsonResponse(200, { categories: [] }));
    if (url.includes("/api/tasks")) {
      return Promise.resolve(jsonResponse(200, { tasks: [task("42", "running")], active: "" }));
    }
    return Promise.resolve(jsonResponse(200, {}));
  });
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("TasksPage 任务行入口(I-2)", () => {
  it("「对话」链接指向 /tasks/:id?tab=sessions(非 /chat?task= 死链)", async () => {
    render(
      <MemoryRouter initialEntries={["/tasks"]}>
        <TasksPage />
      </MemoryRouter>,
    );
    const link = (await screen.findByRole("link", { name: "对话" })) as HTMLAnchorElement;
    expect(link.getAttribute("href")).toBe("/tasks/42?tab=sessions");
  });
});
