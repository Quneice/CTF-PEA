// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import ChatPage from "../ChatPage";
import { setApiBase, setApiToken } from "@/lib/api";
import { useChatStore } from "@/stores/useChatStore";

// 预填契约(2026-12-04 finding-to-chat 设计):
// - /chat?finding=42&agent=pentest → 挂载后拉漏洞详情,输入框预填提及草稿(不自动发送)
// - draftAgent 预置为 URL 指定 agent;agent 不在列表时回退第一个
// - 处理完成后清掉查询参数(防切页签回来重复预填)
function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}

const BASE = "http://127.0.0.1:18787";

function chatFetchMock() {
  return vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const method = init?.method ?? "GET";
    if (url.endsWith("/api/agents")) {
      return Promise.resolve(
        jsonResponse(200, [
          { key: "pentest", name: "渗透测试", role: "assistant", builtin: true },
          { key: "auto", name: "Auto", role: "assistant", builtin: true },
        ]),
      );
    }
    if (url.includes("/api/conversations")) {
      return Promise.resolve(jsonResponse(200, { conversations: [] }));
    }
    if (url.includes("/api/exploration/findings/42")) {
      return Promise.resolve(
        jsonResponse(200, {
          id: 42,
          vuln_class: "sqli",
          name: "SQL 注入-订单查询",
          endpoint: "https://x.example.com/api/orders",
          parameter: "id",
          severity: "high",
          task_id: "7",
          assets: [
            { id: "9", type: "root_domain", label: "x.example.com" },
            { id: "10", type: "ip", label: "203.0.113.7" },
          ],
        }),
      );
    }
    if (method === "POST") {
      return Promise.resolve(jsonResponse(202, {}));
    }
    return Promise.resolve(jsonResponse(200, {}));
  });
}

function renderChat(initialUrl: string) {
  return render(
    <MemoryRouter initialEntries={[initialUrl]}>
      <ChatPage />
    </MemoryRouter>,
  );
}

describe("ChatPage 漏洞预填", () => {
  beforeEach(() => {
    setApiBase(BASE);
    setApiToken("t");
    // jsdom 没有 scrollIntoView;消息区挂载时会调用
    Object.defineProperty(Element.prototype, "scrollIntoView", { value: vi.fn(), configurable: true });
    useChatStore.setState({ activeId: null, conversations: [], messages: [], running: false });
  });
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it("拉回漏洞始终新开会话,不把草稿塞进正在运行的会话", async () => {
    const fetchMock = chatFetchMock();
    vi.stubGlobal("fetch", fetchMock);
    useChatStore.setState({
      activeId: 5,
      conversations: [
        { id: 5, agentKey: "auto", title: "运行中的会话", createdAt: "2026-12-10T00:00:00Z", updatedAt: "2026-12-10T00:00:00Z", running: true },
      ],
      messages: [],
      running: true,
    });
    renderChat("/chat?finding=42&agent=pentest&c=5");

    const editor = await waitFor(() => {
      const el = document.querySelector<HTMLTextAreaElement>("textarea");
      expect(el, "找不到聊天输入框").toBeTruthy();
      return el!;
    });
    await waitFor(() => expect(editor.value).toContain("@[漏洞#42 SQL 注入-订单查询]"));
    // 旧会话已关闭 → 处于新对话草稿态
    expect(useChatStore.getState().activeId).toBeNull();
    expect(document.body.textContent).toContain("开始新对话");
    // 漏洞所属任务自动预选到草稿的任务上下文
    const taskSelect = Array.from(document.querySelectorAll<HTMLSelectElement>("select")).find((s) =>
      Array.from(s.options).some((o) => o.textContent?.includes("#7")),
    );
    expect(taskSelect, "找不到预选任务的下拉框").toBeTruthy();
    expect(taskSelect!.value).toBe("7");
    // 仍然不自动发送
    const sent = fetchMock.mock.calls.some(([p, i]) => String(p).includes("/messages") && (i as RequestInit | undefined)?.method === "POST");
    expect(sent).toBe(false);
  });

  it("预填草稿(提及 token + 指令 + 端点)且不自动发送", async () => {
    const fetchMock = chatFetchMock();
    vi.stubGlobal("fetch", fetchMock);
    renderChat("/chat?finding=42&agent=pentest");

    const editor = await waitFor(() => {
      const el = document.querySelector<HTMLInputElement | HTMLTextAreaElement>("textarea[data-chat-input], input[data-chat-input], textarea, input[placeholder]");
      expect(el, "找不到聊天输入框").toBeTruthy();
      return el!;
    });
    await waitFor(() => expect(editor.value).toContain("@[漏洞#42 SQL 注入-订单查询]"));
    // 资产目标显式列出 + 授权声明(拉回对话根因修复)
    expect(editor.value).toContain("x.example.com");
    expect(editor.value).toContain("203.0.113.7");
    expect(editor.value).toContain("授权声明");
    expect(editor.value).toContain("目标端点:https://x.example.com/api/orders");
    // 不自动发送:任何 POST /conversations/{id}/messages 都不应发生
    const sent = fetchMock.mock.calls.some(([p, i]) => String(p).includes("/messages") && (i as RequestInit | undefined)?.method === "POST");
    expect(sent).toBe(false);
  });

  it("详情拉取失败时回退为仅提及 token 的草稿", async () => {
    const fetchMock = vi.fn((input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith("/api/agents")) {
        return Promise.resolve(
          jsonResponse(200, [{ key: "pentest", name: "渗透测试", role: "assistant", builtin: true }]),
        );
      }
      if (url.includes("/api/exploration/findings/42")) {
        return Promise.resolve(jsonResponse(500, { error: "boom" }));
      }
      if (url.includes("/api/conversations")) {
        return Promise.resolve(jsonResponse(200, { conversations: [] }));
      }
      return Promise.resolve(jsonResponse(200, {}));
    });
    vi.stubGlobal("fetch", fetchMock);
    renderChat("/chat?finding=42&agent=pentest");

    const editor = await waitFor(() => {
      const el = document.querySelector<HTMLTextAreaElement>("textarea");
      expect(el, "找不到聊天输入框").toBeTruthy();
      return el!;
    });
    await waitFor(() => expect(editor.value).toContain("@[漏洞#42]"));
  });
});

// agent 回退:URL 指定的 agent 不在列表时回退第一个(设计 §决策)
describe("ChatPage agent 回退", () => {
  beforeEach(() => {
    setApiBase(BASE);
    setApiToken("t");
  });
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it("指定的 agent 不存在时回退列表第一个", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn((input: RequestInfo | URL) => {
        const url = String(input);
        if (url.endsWith("/api/agents")) {
          return Promise.resolve(
            jsonResponse(200, [{ key: "auto", name: "Auto", role: "assistant", builtin: true }]),
          );
        }
        if (url.includes("/api/conversations")) return Promise.resolve(jsonResponse(200, { conversations: [] }));
        return Promise.resolve(jsonResponse(200, {}));
      }),
    );
    renderChat("/chat?finding=42&agent=ghost-agent");
    // 回退后 draftAgent 为 auto:预填仍生效(草稿写入输入框)
    await waitFor(() => {
      const el = document.querySelector<HTMLTextAreaElement>("textarea");
      expect(el).toBeTruthy();
      expect(el!.value).toContain("@[漏洞#42]");
    });
  });
});
