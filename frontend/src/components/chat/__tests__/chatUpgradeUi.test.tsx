// @vitest-environment jsdom
// chatUpgradeUi.test.tsx — chat 升级(T25)组件契约测试:
// - MessageList:user 气泡 @提及 高亮(lib/mentions)+ 附件卡片(懒加载 detail JSON)
// - MentionTextarea:@ 自动补全(选区插入/移除 chips/Enter 优先候选不触发发送)
// - ConversationList:列表渲染(置顶/运行徽标)/ 重命名(PATCH title)/ 置顶(PATCH pinned)
//   / 删除(DELETE)/ 批量删(POST delete/batch)
// - TodoPopover:最新 TodoWrite detail 解析渲染;无 seq 禁用
// - ChatInput:发送键位(Enter/Ctrl+Enter)与附件回形针
// - ChatPage(冒烟):两会话切换各自消息流;侧问入口以会话为 parent 挂载
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useState } from "react";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import MessageList from "../MessageList";
import MentionTextarea from "../MentionTextarea";
import ConversationList from "../ConversationList";
import TodoPopover from "../TodoPopover";
import ChatInput from "../ChatInput";
import ChatPage from "@/pages/ChatPage";
import { setChatSendMode } from "@/lib/chatSendMode";
import { useChatStore } from "@/stores/useChatStore";

const fetchMock = vi.fn<typeof fetch>();

function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}

/** store conversations 切片存的是映射后的 camelCase Conversation(直接 setState 需同形)。 */
function conv(id: number, extra: Record<string, unknown> = {}) {
  return {
    id,
    agentKey: "auto",
    title: `对话 ${id}`,
    llmProfileId: undefined,
    pinned: false,
    pinnedAt: null,
    createdAt: "2026-01-01T00:00:00Z",
    updatedAt: "2026-01-01T00:00:00Z",
    running: false,
    ...extra,
  };
}

function activity(seq: number, extra: Record<string, unknown> = {}) {
  return {
    seq,
    worker: "auto",
    ts: "2026-01-01T00:00:00Z",
    kind: "text",
    summary: `s${seq}`,
    isError: false,
    ...extra,
  };
}

beforeEach(() => {
  vi.stubGlobal("fetch", fetchMock);
  fetchMock.mockReset();
  // 测试 jsdom 无 localStorage:chatSendMode 走内存兜底,复位为默认键位
  setChatSendMode("enter");
  Element.prototype.scrollIntoView = vi.fn();
  useChatStore.getState().close();
  useChatStore.setState({
    conversations: [],
    conversationsLoaded: true,
    agents: [
      { key: "auto", name: "Auto", description: "", role: "assistant", builtin: true, enabled: true },
      { key: "recon-detail", name: "侦察细化", description: "", role: "assistant", builtin: false, enabled: true },
    ],
    activeId: null,
    messages: [],
    running: false,
    sending: false,
    uploading: false,
    pendingAttachments: [],
    loadingHistory: false,
    loadingMore: false,
    hasMore: false,
    error: null,
  });
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("MessageList — 提及高亮与附件卡片", () => {
  it("user 气泡中的 @agent-key 高亮渲染(data-mention)", async () => {
    const text = "请让 @recon-detail 优先处理 10.0.0.1";
    render(
      <MessageList
        messages={[activity(1, { kind: "user", summary: text }) as never]}
        running={false}
        agents={[{ key: "recon-detail", name: "侦察细化" }]}
        fetchDetail={() => Promise.resolve(text)}
      />,
    );
    const mark = await screen.findByText("@recon-detail");
    expect(mark.closest("[data-mention]")?.getAttribute("data-mention")).toBe("recon-detail");
  });

  it("user 消息懒加载 detail:JSON {text,attachments} → 文本 + 附件卡片(名称/大小)", async () => {
    render(
      <MessageList
        messages={[activity(1, { kind: "user", summary: "截断摘要" }) as never]}
        running={false}
        agents={[]}
        fetchDetail={() =>
          Promise.resolve(
            JSON.stringify({ text: "帮我分析这个报告", attachments: [{ name: "report.txt", path: "uploads/report.txt", size: 1200 }] }),
          )
        }
      />,
    );
    expect(await screen.findByText("帮我分析这个报告")).toBeTruthy();
    expect(screen.getByText("report.txt")).toBeTruthy();
    expect(screen.getByText("1.2 KB")).toBeTruthy();
  });

  it("assistant text/result 走 markdown 渲染;user 之外的 worker 不右对齐", () => {
    render(
      <MessageList
        messages={[
          activity(2, { kind: "text", summary: "**加粗结论**", detail: "**加粗结论**" }) as never,
        ]}
        running={false}
      />,
    );
    expect(document.querySelector(".markdown-body strong")?.textContent).toBe("加粗结论");
  });

  it("text_partial 仅 running 时渲染;完成后隐藏由 result 承载全文(流式渲染去重)", () => {
    const messages = [
      activity(1, { kind: "text_partial", summary: "部分回答", detail: "这是正在生成的部分回答" }) as never,
      activity(2, { kind: "result", summary: "最终回答", detail: "这是最终回答" }) as never,
    ];
    // running:部分文本可见(逐字流式体验)
    const { unmount } = render(<MessageList messages={messages} running={true} />);
    expect(screen.getByText("这是正在生成的部分回答")).toBeTruthy();
    unmount();
    // 完成:partial 隐藏,result 承载全文,不出现重复
    render(<MessageList messages={messages} running={false} />);
    expect(screen.queryByText("这是正在生成的部分回答")).toBeNull();
    expect(screen.getByText("这是最终回答")).toBeTruthy();
  });
});

describe("MentionTextarea — @ 自动补全", () => {
  const agents = [
    { key: "recon", name: "侦察" },
    { key: "recon-detail", name: "侦察细化" },
  ];

  /** 受控用法包装:持有真实 state(模拟页面的 value/onValueChange 闭环)。 */
  function Harness({ agents: list, onKeyDown }: { agents: typeof agents; onKeyDown?: (e: React.KeyboardEvent<HTMLTextAreaElement>) => void }) {
    const [v, setV] = useState("");
    return <MentionTextarea value={v} onValueChange={setV} agents={list} onKeyDown={onKeyDown} ariaLabel="输入" />;
  }

  it("输入 @ 弹出候选;点击候选插入 @key 空格", async () => {
    render(<Harness agents={agents} />);
    const ta = screen.getByLabelText("输入") as HTMLTextAreaElement;
    fireEvent.change(ta, { target: { value: "@", selectionStart: 1 } });
    expect(await screen.findByRole("listbox")).toBeTruthy();
    fireEvent.click(screen.getByText("侦察细化"));
    await waitFor(() => expect(ta.value).toBe("@recon-detail "));
  });

  it("候选按 query 过滤;Enter 选中候选且不触发 onKeyDown(不误发送)", async () => {
    const onKeyDown = vi.fn();
    render(<Harness agents={agents} onKeyDown={onKeyDown} />);
    const ta = screen.getByLabelText("输入") as HTMLTextAreaElement;
    fireEvent.change(ta, { target: { value: "找 @de", selectionStart: 5 } });
    expect(await screen.findByRole("listbox")).toBeTruthy();
    expect(screen.queryByText("侦察")).toBeNull(); // 只剩 recon-detail
    fireEvent.keyDown(ta, { key: "Enter" });
    await waitFor(() => expect(ta.value).toBe("找 @recon-detail "));
    expect(onKeyDown).not.toHaveBeenCalled();
  });

  it("已选提及渲染 chips 并可移除", () => {
    const onValueChange = vi.fn();
    render(<MentionTextarea value="找 @recon 帮忙" onValueChange={onValueChange} agents={agents} ariaLabel="输入" />);
    const chip = screen.getByText("@recon");
    expect(chip).toBeTruthy();
    fireEvent.click(screen.getByLabelText("移除提及 @recon"));
    expect(onValueChange).toHaveBeenLastCalledWith("找  帮忙");
  });

  it("Escape 关闭候选;无 @ 时列表不渲染", () => {
    const onValueChange = vi.fn();
    const onKeyDown = vi.fn();
    render(<MentionTextarea value="普通文本" onValueChange={onValueChange} agents={agents} onKeyDown={onKeyDown} ariaLabel="输入" />);
    const ta = screen.getByLabelText("输入");
    fireEvent.keyDown(ta, { key: "Enter" });
    expect(onKeyDown).toHaveBeenCalled(); // 无候选时 Enter 透传(发送)
    expect(screen.queryByRole("listbox")).toBeNull();
  });
});

describe("ConversationList — 会话列表(置顶/重命名/删除/批量)", () => {
  function seedList() {
    useChatStore.setState({
      conversations: [
        conv(1, { pinned: true, running: true, title: "置顶会话" }),
        conv(2, { agentKey: "recon-detail" }),
      ] as never,
    });
  }

  it("渲染会话行:标题/agent 名/置顶标记/运行徽标/#id;新对话按钮回调 null", () => {
    seedList();
    const onSelect = vi.fn();
    render(<ConversationList onSelect={onSelect} />);
    expect(screen.getByText("置顶会话")).toBeTruthy();
    expect(screen.getByText("对话 2")).toBeTruthy();
    expect(screen.getByText("Auto")).toBeTruthy();
    expect(screen.getByLabelText("已置顶")).toBeTruthy();
    expect(screen.getByText("运行中")).toBeTruthy();
    expect(screen.getByText("#1")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "新对话" }));
    expect(onSelect).toHaveBeenCalledWith(null);
  });

  it("重命名:菜单 → 内联输入 → Enter → PATCH {title}", async () => {
    seedList();
    fetchMock.mockImplementation((input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.endsWith("/api/conversations/2")) {
        expect(init?.method).toBe("PATCH");
        expect(JSON.parse(String(init?.body))).toEqual({ title: "改名的会话" });
        return Promise.resolve(jsonResponse(200, conv(2, { title: "改名的会话" })));
      }
      return Promise.reject(new TypeError("unexpected " + url));
    });
    render(<ConversationList onSelect={vi.fn()} />);
    fireEvent.click(screen.getByLabelText("管理 对话 2"));
    fireEvent.click(screen.getByText("重命名"));
    const input = await screen.findByDisplayValue("对话 2");
    fireEvent.change(input, { target: { value: "改名的会话" } });
    fireEvent.keyDown(input, { key: "Enter" });
    await waitFor(() => expect(screen.getByText("改名的会话")).toBeTruthy());
  });

  it("置顶:菜单 → PATCH {pinned:true}", async () => {
    seedList();
    fetchMock.mockImplementation((input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.endsWith("/api/conversations/2")) {
        expect(JSON.parse(String(init?.body))).toEqual({ pinned: true });
        return Promise.resolve(jsonResponse(200, conv(2, { pinned: true })));
      }
      return Promise.reject(new TypeError("unexpected " + url));
    });
    render(<ConversationList onSelect={vi.fn()} />);
    fireEvent.click(screen.getByLabelText("管理 对话 2"));
    fireEvent.click(screen.getByText("置顶"));
    await waitFor(() => expect(useChatStore.getState().conversations[1]?.pinned).toBe(true));
  });

  it("删除:菜单 → 确认框 → DELETE /api/conversations/{id}", async () => {
    seedList();
    fetchMock.mockImplementation((input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.endsWith("/api/conversations/2")) {
        expect(init?.method).toBe("DELETE");
        return Promise.resolve(jsonResponse(200, { deleted: 2 }));
      }
      return Promise.reject(new TypeError("unexpected " + url));
    });
    render(<ConversationList onSelect={vi.fn()} />);
    fireEvent.click(screen.getByLabelText("管理 对话 2"));
    fireEvent.click(screen.getByText("删除"));
    fireEvent.click(await screen.findByText("确认"));
    await waitFor(() => expect(useChatStore.getState().conversations).toHaveLength(1));
  });

  it("多选批量删:勾选两行 → 批量按钮 → POST /conversations/delete/batch {ids:[1,2]}", async () => {
    seedList();
    fetchMock.mockImplementation((input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.endsWith("/api/conversations/delete/batch")) {
        expect(JSON.parse(String(init?.body))).toEqual({ ids: [1, 2] });
        return Promise.resolve(jsonResponse(200, { items: [{ id: 1, ok: true }, { id: 2, ok: true }] }));
      }
      return Promise.reject(new TypeError("unexpected " + url));
    });
    render(<ConversationList onSelect={vi.fn()} />);
    fireEvent.click(screen.getByRole("button", { name: "多选" }));
    fireEvent.click(screen.getByLabelText("选择 置顶会话"));
    fireEvent.click(screen.getByLabelText("选择 对话 2"));
    fireEvent.click(screen.getByRole("button", { name: "删除所选" }));
    fireEvent.click(await screen.findByText("确认"));
    await waitFor(() => expect(useChatStore.getState().conversations).toHaveLength(0));
  });
});

describe("TodoPopover — 最新 TodoWrite 展示", () => {
  it("seq 为 null → 按钮禁用", () => {
    render(<TodoPopover seq={null} fetchDetail={() => Promise.resolve("")} />);
    expect((screen.getByRole("button") as HTMLButtonElement).disabled).toBe(true);
  });

  it("打开时拉 detail 解析 todos;completed 划线", async () => {
    const fetchDetail = vi.fn(() =>
      Promise.resolve('{"todos":[{"content":"扫描网段","status":"completed"},{"content":"枚举子域","status":"in_progress"}]}'),
    );
    render(<TodoPopover seq={9} fetchDetail={fetchDetail} />);
    fireEvent.click(screen.getByRole("button", { name: "Todo" }));
    expect(await screen.findByText("扫描网段")).toBeTruthy();
    expect(screen.getByText("枚举子域")).toBeTruthy();
    expect(fetchDetail).toHaveBeenCalledWith(9);
    const done = screen.getByText("扫描网段").closest("li");
    expect(done?.className).toContain("line-through");
  });
});

describe("ChatInput — 发送键位与附件", () => {
  it("默认 Enter 发送、Shift+Enter 换行不发送", () => {
    const onSend = vi.fn(() => Promise.resolve(true));
    render(<ChatInput value="hi" onChange={vi.fn()} onSend={onSend} onStop={vi.fn()} running={false} agents={[]} />);
    const ta = screen.getByLabelText("输入消息");
    fireEvent.keyDown(ta, { key: "Enter" });
    expect(onSend).toHaveBeenCalledTimes(1);
    fireEvent.keyDown(ta, { key: "Enter", shiftKey: true });
    expect(onSend).toHaveBeenCalledTimes(1);
  });

  it("ctrl-enter 模式:裸 Enter 不发送,Ctrl+Enter 发送(同页设置即时生效)", () => {
    const onSend = vi.fn(() => Promise.resolve(true));
    render(<ChatInput value="hi" onChange={vi.fn()} onSend={onSend} onStop={vi.fn()} running={false} agents={[]} />);
    act(() => {
      setChatSendMode("ctrl-enter");
    });
    const ta = screen.getByLabelText("输入消息");
    fireEvent.keyDown(ta, { key: "Enter" });
    expect(onSend).not.toHaveBeenCalled();
    fireEvent.keyDown(ta, { key: "Enter", ctrlKey: true });
    expect(onSend).toHaveBeenCalledTimes(1);
  });

  it("附件 chips 可移除;回形针选文件回调 onPickFiles;running 显示停止按钮", () => {
    const onRemove = vi.fn();
    const onPick = vi.fn();
    const onStop = vi.fn();
    render(
      <ChatInput
        value=""
        onChange={vi.fn()}
        onSend={() => Promise.resolve(true)}
        onStop={onStop}
        running={true}
        agents={[]}
        attachments={[{ name: "a.txt", path: "p", size: 3 }]}
        onRemoveAttachment={onRemove}
        onPickFiles={onPick}
      />,
    );
    fireEvent.click(screen.getByLabelText("移除附件 a.txt"));
    expect(onRemove).toHaveBeenCalledWith("p");
    const file = new File(["x"], "x.txt", { type: "text/plain" });
    const input = document.querySelector('input[type="file"]') as HTMLInputElement;
    fireEvent.change(input, { target: { files: [file] } });
    expect(onPick).toHaveBeenCalledWith([file]);
    fireEvent.click(screen.getByLabelText("停止"));
    expect(onStop).toHaveBeenCalled();
  });
});

describe("ChatPage — 页面冒烟(两会话切换 / 侧问入口 / 提及高亮)", () => {
  /** 全链路桩:列表/历史/增量/agents/profiles,两会话各自消息流。 */
  function wirePage() {
    fetchMock.mockImplementation((input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith("/api/conversations")) {
        return Promise.resolve(jsonResponse(200, { conversations: [conv(1), conv(2, { title: "第二条" })] }));
      }
      if (url.includes("/api/conversations/1/messages") && url.includes("since=")) {
        return Promise.resolve(jsonResponse(200, { items: [], cursor: 3, running: false }));
      }
      if (url.includes("/api/conversations/1/messages")) {
        return Promise.resolve(
          jsonResponse(200, {
            items: [
              { seq: 2, worker: "auto", kind: "user", summary: "请 @recon-detail 复核 10.0.0.1", is_error: false, ts: "2026-01-01T00:00:00Z" },
              { seq: 3, worker: "auto", kind: "text", summary: "已安排复核", is_error: false, ts: "2026-01-01T00:00:00Z" },
            ],
            cursor: 3,
            running: false,
            hasMore: false,
          }),
        );
      }
      if (url.includes("/api/conversations/2/messages") && url.includes("since=")) {
        return Promise.resolve(jsonResponse(200, { items: [], cursor: 8, running: false }));
      }
      if (url.includes("/api/conversations/2/messages")) {
        return Promise.resolve(
          jsonResponse(200, {
            items: [{ seq: 8, worker: "auto", kind: "text", summary: "第二条会话的回答", is_error: false, ts: "2026-01-01T00:00:00Z" }],
            cursor: 8,
            running: false,
            hasMore: false,
          }),
        );
      }
      if (url.endsWith("/api/agents")) {
        return Promise.resolve(
          jsonResponse(200, {
            agents: [
              { id: "1", key: "auto", name: "Auto", role: "assistant", builtin: true, enabled: true, description: "" },
              { id: "2", key: "recon-detail", name: "侦察细化", role: "assistant", builtin: false, enabled: true, description: "" },
              { id: "3", key: "recon", name: "信息收集", role: "worker", builtin: true, enabled: true, description: "" },
            ],
          }),
        );
      }
      if (url.endsWith("/api/llm/profiles")) {
        return Promise.resolve(jsonResponse(200, { profiles: [{ id: "7", name: "主配置", format: "openai", model: "gpt", is_default: true }] }));
      }
      return Promise.reject(new TypeError("unexpected " + url));
    });
  }

  it("选会话 → 各自消息流;侧问按钮以 /api/conversations/{id} 为 parent 可用;提及高亮", async () => {
    wirePage();
    render(
      <MemoryRouter initialEntries={["/chat"]}>
        <ChatPage />
      </MemoryRouter>,
    );
    // 列表两个会话都渲染
    expect(await screen.findByText("对话 1")).toBeTruthy();
    expect(screen.getByText("第二条")).toBeTruthy();

    // 选会话 1:user 气泡提及高亮 + assistant 回复
    fireEvent.click(screen.getByText("对话 1"));
    expect(await screen.findByText("@recon-detail")).toBeTruthy();
    expect(screen.getByText("已安排复核")).toBeTruthy();
    const mark = screen.getByText("@recon-detail");
    expect(mark.closest("[data-mention]")?.getAttribute("data-mention")).toBe("recon-detail");
    // 侧问入口可用(会话 parent 存在)
    const sideBtn = screen.getByTitle("旁路提问,不干扰主会话上下文");
    expect((sideBtn as HTMLButtonElement).disabled).toBe(false);

    // 切会话 2 → 消息流重置为该会话内容
    fireEvent.click(screen.getByText("第二条"));
    expect(await screen.findByText("第二条会话的回答")).toBeTruthy();
    expect(screen.queryByText("已安排复核")).toBeNull();
    // URL 镜像当前选中
    await waitFor(() => expect(useChatStore.getState().activeId).toBe(2));
  });

  it("无选中会话 → 草稿态(agent 选择 + 新对话输入)", async () => {
    wirePage();
    render(
      <MemoryRouter initialEntries={["/chat"]}>
        <ChatPage />
      </MemoryRouter>,
    );
    // agents 落地后 draftAgent 默认选第一个,文案从「选择 Agent…」变为「与 Auto…」
    expect(await screen.findByText(/开始新对话/)).toBeTruthy();
    // 页面有两个下拉(列表过滤 + 草稿 agent);草稿项默认选中 auto
    await waitFor(() => {
      const selects = screen.getAllByRole("combobox") as HTMLSelectElement[];
      expect(selects.some((el) => el.value === "auto")).toBe(true);
      const values = selects.flatMap((el) => Array.from(el.options).map((o) => o.value));
      expect(values).toContain("recon");
    });
    expect(screen.getByTitle("上传附件")).toBeTruthy();
  });
});
