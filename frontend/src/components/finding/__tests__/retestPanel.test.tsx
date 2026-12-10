// @vitest-environment jsdom
// retestPanel.test.tsx — RetestPanel 复测会话跳转(终审 I-4):
// conversationId != null 的记录渲染为 /chat?c=<id> 链接(对齐上游 finding-retest-panel
// 的「查看会话」,ChatPage 以 ?c= 恢复选中);null(会话已删除)保持纯文本无链接。
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import RetestPanel from "../RetestPanel";
import { useRetestsStore, type FindingRetest } from "@/stores/useRetestsStore";

function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}

const fetchMock = vi.fn<typeof fetch>();

function retest(extra: Partial<FindingRetest> = {}): FindingRetest {
  return {
    id: "1",
    findingId: "3",
    conversationId: 5,
    status: "completed",
    verdict: "reproduced",
    notes: "",
    summary: "仍可复现:原接口未加鉴权",
    evidence: "",
    error: "",
    createdAt: "2026-01-01T00:00:00Z",
    startedAt: null,
    finishedAt: null,
    ...extra,
  };
}

/** 直接注入 store(不走 load),fetch 只兜组件挂载时的 load 轮询,回同样数据。 */
function wireRetests(items: FindingRetest[]) {
  useRetestsStore.setState({
    itemsFindingId: "3",
    items,
    itemsLoading: false,
    itemsError: null,
    active: [],
    starting: false,
    startError: null,
  });
  fetchMock.mockImplementation((input: RequestInfo | URL) => {
    const url = String(input);
    if (url.endsWith("/api/exploration/findings/3/retests")) {
      return Promise.resolve(
        jsonResponse(200, {
          retests: items.map((r) => ({
            id: Number(r.id),
            finding_id: Number(r.findingId),
            conversation_id: r.conversationId,
            status: r.status,
            verdict: r.verdict,
            summary: r.summary,
          })),
        }),
      );
    }
    return Promise.reject(new TypeError("unexpected " + url));
  });
}

function renderPanel() {
  return render(
    <MemoryRouter initialEntries={["/tasks/7?tab=retests"]}>
      <RetestPanel findingId="3" findingName="未授权访问" />
    </MemoryRouter>,
  );
}

beforeEach(() => {
  vi.stubGlobal("fetch", fetchMock);
  fetchMock.mockReset();
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("RetestPanel 复测会话跳转(I-4)", () => {
  it("conversationId 存在 → 会话号渲染为 /chat?c=<id> 链接", () => {
    wireRetests([retest()]);
    renderPanel();
    const link = screen.getByRole("link") as HTMLAnchorElement;
    expect(link.getAttribute("href")).toBe("/chat?c=5");
    expect(link.textContent).toContain("复测会话 #5");
  });

  it("conversationId 为 null(会话已删除)→ 纯文本,无链接", () => {
    wireRetests([retest({ conversationId: null })]);
    renderPanel();
    expect(screen.getByText("会话已删除")).toBeTruthy();
    expect(screen.queryByRole("link")).toBeNull();
  });

  it("pending 进行中的记录同样出链接(复测刚启动即可跳去围观)", () => {
    wireRetests([retest({ status: "running", verdict: "", conversationId: 9 })]);
    renderPanel();
    const link = screen.getByRole("link") as HTMLAnchorElement;
    expect(link.getAttribute("href")).toBe("/chat?c=9");
  });
});

// 拉回对话(2026-12-04 finding-to-chat 设计):行内「拉回对话」按钮触发
// onChat 回调并携带 finding;未挂回调时不渲染按钮。
import FindingsTable from '../FindingsTable';
import type { FindingRow } from '@/stores/useFindingsStore';

describe('FindingsTable 行内拉回对话', () => {
  const row: FindingRow = {
    id: 'f1',
    findingId: '42',
    name: 'SQL 注入-订单查询',
    vulnClass: 'sqli',
    severity: 'high',
    status: 'pending',
    endpoint: 'https://x.example.com/api/orders',
  } as unknown as FindingRow;

  it('挂 onChat 时渲染按钮并携带 finding 触发', () => {
    const onChat = vi.fn();
    render(<FindingsTable items={[row]} actions={{ onChat }} />);
    const btn = screen.getByRole('button', { name: `拉回对话 ${row.name}` });
    fireEvent.click(btn);
    expect(onChat).toHaveBeenCalledWith(row);
  });

  it('未挂 onChat 时不渲染按钮', () => {
    render(<FindingsTable items={[row]} actions={{}} />);
    expect(screen.queryByRole('button', { name: `拉回对话 ${row.name}` })).toBeNull();
  });
});

// 误触修复(用户反馈):severity/status 单元格的空白区域点击也会冒泡到行级
// onRowClick → 误入详情页。单元格整体必须阻止冒泡(与操作列同款)。
describe('FindingsTable 严重度/状态单元格不冒泡到行点击', () => {
  const row: FindingRow = {
    id: 'f9',
    findingId: '453',
    name: '路径遍历',
    vulnClass: 'lfi',
    severity: 'medium',
    status: 'pending',
  } as unknown as FindingRow;

  function setup() {
    const onRowClick = vi.fn();
    render(
      <table>
        <tbody>
          <FindingsTable items={[row]} actions={{ onRowClick, onSeverityChange: vi.fn(), onStatusChange: vi.fn() }} />
        </tbody>
      </table>,
    );
    return onRowClick;
  }

  it('点击严重度单元格空白处不触发行点击', () => {
    const onRowClick = setup();
    const select = screen.getByLabelText('调整严重度 #453');
    fireEvent.click(select.closest('td')!);
    expect(onRowClick).not.toHaveBeenCalled();
  });

  it('点击状态单元格空白处不触发行点击', () => {
    const onRowClick = setup();
    const select = screen.getByLabelText('调整状态 #453');
    fireEvent.click(select.closest('td')!);
    expect(onRowClick).not.toHaveBeenCalled();
  });

  it('对照:点击名称单元格仍触发行点击(测试有效性)', () => {
    const onRowClick = setup();
    fireEvent.click(screen.getByText('路径遍历'));
    expect(onRowClick).toHaveBeenCalledWith(row);
  });
});
