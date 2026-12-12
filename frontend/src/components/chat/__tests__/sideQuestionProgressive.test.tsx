// @vitest-environment jsdom
// 侧问渐进渲染:running 且后端已推送部分回答时,前端必须把已有文本渲染出来
// (此前只画 spinner,整条链路的流式能力被 UI 丢弃,体感等待=完整生成时间)。
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import SideQuestionWorkspace from "../SideQuestionWorkspace";

vi.mock("@/lib/sse", () => ({
  openSSE: vi.fn(() => () => undefined),
}));

const fetchMock = vi.fn<typeof fetch>();

function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}

beforeEach(() => {
  vi.stubGlobal("fetch", fetchMock);
  fetchMock.mockReset();
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("SideQuestionWorkspace 渐进渲染", () => {
  it("running 且已有部分回答时渲染文本,而不是只画 spinner", async () => {
    fetchMock.mockImplementation((input: RequestInfo | URL) => {
      if (String(input).includes("/side-questions")) {
        return Promise.resolve(
          jsonResponse(200, {
            items: [
              {
                id: "btw-1",
                question: "这个站有没有注入?",
                // 后端每 250ms persist 的部分回答
                answer: "从已返回的部分看,login.php 的参数存在拼接迹象",
                status: "running",
                model: {},
                created_at: "2026-12-05T10:00:00Z",
              },
            ],
            snapshot: null,
          }),
        );
      }
      return Promise.resolve(jsonResponse(200, {}));
    });

    render(<SideQuestionWorkspace parent="/api/tasks/7/chat" />);
    fireEvent.click(screen.getByText("侧问"));

    await waitFor(() => {
      expect(document.body.textContent).toContain("login.php 的参数存在拼接迹象");
    });
  });

  it("running 且尚无任何回答时保持 spinner(不渲染空 markdown)", async () => {
    fetchMock.mockImplementation((input: RequestInfo | URL) => {
      if (String(input).includes("/side-questions")) {
        return Promise.resolve(
          jsonResponse(200, {
            items: [
              {
                id: "btw-2",
                question: "先想想",
                answer: "",
                status: "running",
                model: {},
                created_at: "2026-12-05T10:00:00Z",
              },
            ],
            snapshot: null,
          }),
        );
      }
      return Promise.resolve(jsonResponse(200, {}));
    });

    render(<SideQuestionWorkspace parent="/api/tasks/7/chat" />);
    fireEvent.click(screen.getByText("侧问"));
    await waitFor(() => expect(screen.getByText(/思考中|生成中/)).toBeDefined());
    expect(screen.queryByTestId("side-answer") ?? null);
    // 无文本时不渲染空的 side-answer 块
    expect(document.querySelectorAll('[data-kind="side-answer"]').length).toBe(0);
  });
});
