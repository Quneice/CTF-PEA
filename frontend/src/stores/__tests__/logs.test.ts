// Logs store 测试 — 服务日志实时 tail 域(SSE 订阅 / 环形缓冲 / 暂停恢复 / since 续拉 / 历史翻页 / 过滤)。
// server 契约(逐一 grep 核实:server/server.go:818-819 路由 + server/logsink.go + server/server.go:3252-3350):
// - SSE GET /api/logs/stream?since=<seq>:message 帧 = LogLine JSON {seq, db_id?, ts, level, tag, text};
//   连接即重放 ring 中 seq>since 的行(上限 1000),之后逐行推送。
//   注意:streamLogs 只发 data: 行、不发 id: 行,EventSource 原生 Last-Event-ID 在此端点是空操作 ——
//   store 必须自己从 JSON.seq 记录游标,断线显式以 since=<lastSeq> 重建。
// - GET /api/logs?since=<seq>&limit=N → {items:[LogLine], cursor}(续拉缺口用;
//   server recent() 超限保留「最新」N 行,getLogs 把 limit 钳到 ring cap 3000)
// - GET /api/logs/history?before=<db_id>&limit=200 → {items, has_more}(items 按时间倒序,seq 为 0;
//   前端赋合成负 seq 保持去重;按 db_id 去重)
// 钉子(controller Review Focus #1):环形缓冲 3000 行超限截头部;暂停时 UI 冻结但缓冲继续;
// 恢复后按暂停时最后可见 seq 循环续拉(GET /api/logs?since=,短页/无前进终止)。
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  LOG_RING_MAX,
  RESUME_PAGE,
  SSE_RECONNECT_MS,
  filterLines,
  logCounts,
  useLogsStore,
  type LogLine,
} from "../useLogsStore";

class EventSourceStub {
  static last: EventSourceStub | null = null;
  url: string;
  closed = false;
  onmessage: ((ev: MessageEvent) => void) | null = null;
  onerror: ((ev: Event) => void) | null = null;
  onopen: ((ev: Event) => void) | null = null;
  constructor(url: string) {
    this.url = url;
    EventSourceStub.last = this;
  }
  close() {
    this.closed = true;
  }
}

const fetchMock = vi.fn<typeof fetch>();

function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}

/** SSE message 帧体(LogLine JSON,snake_case)。 */
function logFrame(seq: number, extra: Record<string, unknown> = {}): string {
  return JSON.stringify({
    seq,
    db_id: 500 + seq,
    ts: "2026-01-01T00:00:00Z",
    level: "info",
    tag: "pg",
    text: `日志 ${seq}`,
    ...extra,
  });
}

function pushFrame(seq: number, extra: Record<string, unknown> = {}) {
  EventSourceStub.last!.onmessage?.({ data: logFrame(seq, extra) } as MessageEvent);
}

/** 续拉端点桩:GET /api/logs?since= 按 since 分发页(协作式分页模拟)。 */
function wireCatchup(pages: (since: number) => unknown[]) {
  fetchMock.mockImplementation((input: RequestInfo | URL) => {
    const url = String(input);
    if (url.includes("/api/logs?")) {
      const since = Number(url.match(/since=(\d+)/)?.[1] ?? "0");
      const items = pages(since);
      return Promise.resolve(jsonResponse(200, { items, cursor: since + items.length }));
    }
    return Promise.reject(new TypeError("unexpected " + url));
  });
}

/** 造一段续拉条目(seq from..to,闭区间)。 */
function seqRange(from: number, to: number): unknown[] {
  const out: unknown[] = [];
  for (let seq = from; seq <= to; seq++) {
    out.push({ seq, db_id: 500 + seq, ts: "2026-01-01T00:00:00Z", level: "info", tag: "pg", text: `日志 ${seq}` });
  }
  return out;
}

beforeEach(() => {
  vi.stubGlobal("EventSource", EventSourceStub as unknown as typeof EventSource);
  vi.stubGlobal("fetch", fetchMock);
  fetchMock.mockReset();
  EventSourceStub.last = null;
  useLogsStore.getState().close();
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  EventSourceStub.last = null;
});

describe("useLogsStore — SSE 实时 tail", () => {
  it("open 连接 /api/logs/stream?since=0;message 帧 JSON 按 seq 入缓冲", () => {
    useLogsStore.getState().open();
    const es = EventSourceStub.last!;
    expect(es.url).toContain("/api/logs/stream");
    expect(es.url).toContain("since=0");

    es.onopen?.({} as Event);
    expect(useLogsStore.getState().live).toBe(true);

    pushFrame(1);
    pushFrame(2);
    pushFrame(3, { level: "warn", tag: "guard", text: "越界拦截" });

    const s = useLogsStore.getState();
    expect(s.lines).toHaveLength(3);
    expect(s.lines.map((l) => l.seq)).toEqual([1, 2, 3]);
    expect(s.lines[2].level).toBe("warn");
    expect(s.lines[2].tag).toBe("guard");
    expect(s.lines[2].text).toBe("越界拦截");
  });

  it("重复 seq 去重:重连重放不产生重复行", () => {
    useLogsStore.getState().open();
    pushFrame(1);
    pushFrame(2);
    pushFrame(2); // 断线重放/重连重叠
    pushFrame(1);
    expect(useLogsStore.getState().lines).toHaveLength(2);
  });

  it("畸形帧(非 JSON/缺 seq)忽略,不影响缓冲", () => {
    useLogsStore.getState().open();
    pushFrame(1);
    EventSourceStub.last!.onmessage?.({ data: "not-json" } as MessageEvent);
    EventSourceStub.last!.onmessage?.({ data: JSON.stringify({ ts: "2026-01-01T00:00:00Z" }) } as MessageEvent);
    expect(useLogsStore.getState().lines).toHaveLength(1);
  });
});

describe("useLogsStore — 环形缓冲 3000 截断", () => {
  it("超限截头部:3100 帧后保留最后 3000 行", () => {
    useLogsStore.getState().open();
    for (let seq = 1; seq <= LOG_RING_MAX + 100; seq++) pushFrame(seq);
    const s = useLogsStore.getState();
    expect(s.lines).toHaveLength(LOG_RING_MAX);
    expect(s.lines[0].seq).toBe(101); // 头部 100 行被截断
    expect(s.lines[s.lines.length - 1].seq).toBe(LOG_RING_MAX + 100);
  });
});

describe("useLogsStore — 暂停/恢复(UI 冻结、缓冲继续、按最后 seq 续拉)", () => {
  it("暂停后 UI 冻结在快照,缓冲继续增长", () => {
    useLogsStore.getState().open();
    pushFrame(1);
    pushFrame(2);
    pushFrame(3);
    useLogsStore.getState().pause();

    pushFrame(4);
    pushFrame(5);

    const s = useLogsStore.getState();
    expect(s.paused).toBe(true);
    expect(s.lines).toHaveLength(5); // 缓冲继续
    expect(s.visibleLines).toHaveLength(3); // UI 冻结在暂停时刻
    expect(s.visibleLines.map((l) => l.seq)).toEqual([1, 2, 3]);
  });

  it("恢复:解冻并按暂停时最后可见 seq 续拉缺口(SSE 停摆的帧经 GET /api/logs?since= 补齐)", async () => {
    useLogsStore.getState().open();
    pushFrame(1);
    pushFrame(2);
    pushFrame(3);
    useLogsStore.getState().pause();

    // 暂停期间 SSE 没送来 4/5(连接停摆),缓冲里也没有
    wireCatchup(() => seqRange(4, 5));
    await useLogsStore.getState().resume();

    const s = useLogsStore.getState();
    expect(s.paused).toBe(false);
    const calls = fetchMock.mock.calls.filter((c) => String(c[0]).includes("/api/logs?"));
    expect(calls).toHaveLength(1);
    expect(String(calls[0][0])).toContain("since=3"); // 暂停时最后可见 seq
    expect(String(calls[0][0])).toContain(`limit=${RESUME_PAGE}`); // 页满额:一次拿全 ring
    expect(s.lines.map((l) => l.seq)).toEqual([1, 2, 3, 4, 5]); // 缺口补齐
    expect(s.visibleLines.map((l) => l.seq)).toEqual([1, 2, 3, 4, 5]); // UI 解冻追上
  });

  it("恢复时缓冲已含暂停期帧:续拉重叠帧去重,不重复", async () => {
    useLogsStore.getState().open();
    pushFrame(1);
    pushFrame(2);
    useLogsStore.getState().pause();
    pushFrame(3); // 暂停期缓冲继续
    pushFrame(4);

    wireCatchup(() => seqRange(3, 4));
    await useLogsStore.getState().resume();

    expect(useLogsStore.getState().lines.map((l) => l.seq)).toEqual([1, 2, 3, 4]);
  });

  it("清屏:lines/visibleLines 清空,连接与游标保留", () => {
    useLogsStore.getState().open();
    pushFrame(1);
    pushFrame(2);
    useLogsStore.getState().clear();
    const s = useLogsStore.getState();
    expect(s.lines).toHaveLength(0);
    expect(s.visibleLines).toHaveLength(0);
    expect(EventSourceStub.last!.closed).toBe(false); // 流仍在
    pushFrame(3);
    expect(useLogsStore.getState().lines).toHaveLength(1);
  });

  it("缺口 >500 行也不丢:600 行缺段一页(page=ring cap)全量补齐 [1..600]", async () => {
    useLogsStore.getState().open();
    pushFrame(1); // frozenSeq = 1
    useLogsStore.getState().pause();

    // 暂停期间灌入 599 行(2..600),SSE 停摆全部未达缓冲
    wireCatchup((since) => (since === 1 ? seqRange(2, 600) : []));
    await useLogsStore.getState().resume();

    const s = useLogsStore.getState();
    expect(s.lines).toHaveLength(600);
    expect(s.lines.map((l) => l.seq)).toEqual(Array.from({ length: 600 }, (_, i) => i + 1)); // [1..600] 全补齐不丢
    const calls = fetchMock.mock.calls.filter((c) => String(c[0]).includes("/api/logs?"));
    expect(calls).toHaveLength(1); // 页=ring cap,一轮即全量,短页终止
  });

  it("续拉循环:满页后按最小 seq 向前再抓,短页终止且合并保持升序", async () => {
    useLogsStore.getState().open();
    pushFrame(1); // frozenSeq = 1
    useLogsStore.getState().pause();

    // 第 1 轮:满页(page=3000)seq 501..3500;第 2 轮(since=500):短页 seq 2..500
    wireCatchup((since) => (since === 1 ? seqRange(501, 3500) : seqRange(2, 500)));
    await useLogsStore.getState().resume();

    const calls = fetchMock.mock.calls.filter((c) => String(c[0]).includes("/api/logs?"));
    expect(calls).toHaveLength(2);
    expect(String(calls[0][0])).toContain("since=1");
    expect(String(calls[1][0])).toContain("since=500"); // 第 1 轮最小 seq-1 向前走

    // 合并 [1] + [2..500] + [501..3500] = 3500 行,环形截头部留最后 3000(501..3500)
    const s = useLogsStore.getState();
    expect(s.lines).toHaveLength(LOG_RING_MAX);
    expect(s.lines[0].seq).toBe(501);
    s.lines.forEach((l, i) => expect(l.seq).toBe(501 + i)); // 升序连续,不乱序
  });

  it("续拉在途时再点暂停:帧落缓冲、快照不动(暂停语义优先)", async () => {
    useLogsStore.getState().open();
    pushFrame(1);
    pushFrame(2); // frozenSeq = 2
    useLogsStore.getState().pause();

    let resolveFetch: ((r: Response) => void) | null = null;
    fetchMock.mockImplementation(
      () =>
        new Promise<Response>((resolve) => {
          resolveFetch = resolve;
        }),
    );
    const resuming = useLogsStore.getState().resume(); // fetch 在途
    await Promise.resolve();
    pushFrame(3); // 在途期间直播帧到达
    useLogsStore.getState().pause(); // 用户又点了暂停(resume 仍未返回)
    const snapshotAtSecondPause = useLogsStore.getState().visibleLines;

    resolveFetch!(jsonResponse(200, { items: seqRange(3, 5), cursor: 5 }));
    await resuming;

    const s = useLogsStore.getState();
    expect(s.paused).toBe(true); // 暂停态不被 resume 收尾破坏
    expect(s.lines.map((l) => l.seq)).toEqual([1, 2, 3, 4, 5]); // 续拉帧落缓冲
    expect(s.visibleLines).toBe(snapshotAtSecondPause); // 快照保持在第二次暂停时刻
  });
});

describe("useLogsStore — 断线重连(since=最后 seq 显式重建)", () => {
  it("onError 熄灯并按 lastSeq 重建连接;旧连接关闭", () => {
    vi.useFakeTimers();
    useLogsStore.getState().open();
    const first = EventSourceStub.last!;
    pushFrame(1);
    pushFrame(7);
    first.onerror?.({} as Event);
    expect(useLogsStore.getState().live).toBe(false);
    expect(EventSourceStub.last).toBe(first); // 未到重连时刻,连接未重建

    vi.advanceTimersByTime(SSE_RECONNECT_MS);
    const second = EventSourceStub.last!;
    expect(second).not.toBe(first);
    expect(second.url).toContain("since=7"); // 显式续传最后 seq
    expect(first.closed).toBe(true);
  });

  it("close 关闭连接并清空重连定时器", () => {
    vi.useFakeTimers();
    useLogsStore.getState().open();
    const es = EventSourceStub.last!;
    es.onerror?.({} as Event);
    useLogsStore.getState().close();
    expect(es.closed).toBe(true);
    vi.advanceTimersByTime(SSE_RECONNECT_MS * 5);
    expect(EventSourceStub.last).toBe(es); // 没有再重建
  });

  it("重复 open 先关旧连接(幂等)", () => {
    useLogsStore.getState().open();
    const first = EventSourceStub.last!;
    useLogsStore.getState().open();
    expect(first.closed).toBe(true);
    expect(EventSourceStub.last).not.toBe(first);
    expect(EventSourceStub.last!.url).toContain("since=0");
  });
});

describe("useLogsStore — 历史翻页(GET /api/logs/history)", () => {
  it("hasMore 初始 true(回溯入口可达);首拉 has_more=false 后熄灭", async () => {
    expect(useLogsStore.getState().hasMore).toBe(true); // 按钮初始可达,不依赖先成功一次
    useLogsStore.getState().open();
    pushFrame(1);
    fetchMock.mockImplementation((input: RequestInfo | URL) =>
      String(input).includes("/api/logs/history")
        ? Promise.resolve(jsonResponse(200, { items: [], has_more: false }))
        : Promise.reject(new TypeError("unexpected " + input)),
    );
    await useLogsStore.getState().loadHistory();
    expect(useLogsStore.getState().hasMore).toBe(false); // 服务端确认无更早 → UI 禁用
  });

  it("loadHistory:取更早页、赋合成 seq 前插、has_more 透传", async () => {
    useLogsStore.getState().open();
    pushFrame(1); // db_id 501
    pushFrame(2); // db_id 502

    fetchMock.mockImplementation((input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("/api/logs/history")) {
        expect(url).toContain("before=501"); // 当前最小 db_id
        expect(url).toContain("limit=200");
        return Promise.resolve(
          jsonResponse(200, {
            items: [
              { db_id: 500, ts: "2026-01-01T00:00:00Z", level: "info", tag: "pg", text: "更早 500" },
              { db_id: 499, ts: "2025-12-31T23:59:59Z", level: "error", tag: "pg", text: "更早 499" },
            ],
            has_more: true,
          }),
        );
      }
      return Promise.reject(new TypeError("unexpected " + url));
    });
    await useLogsStore.getState().loadHistory();

    const s = useLogsStore.getState();
    expect(s.lines).toHaveLength(4);
    expect(s.lines[0].text).toBe("更早 499"); // 最旧的排最前(合成 seq 最小)
    expect(s.lines[3].seq).toBe(2);
    expect(s.hasMore).toBe(true);
    expect(s.loadingHistory).toBe(false);
  });

  it("再次翻页按 db_id 去重,不重复前插", async () => {
    useLogsStore.getState().open();
    pushFrame(1);
    const historyPage = {
      items: [{ db_id: 500, ts: "2026-01-01T00:00:00Z", level: "info", tag: "pg", text: "更早 500" }],
      has_more: false,
    };
    fetchMock.mockImplementation((input: RequestInfo | URL) =>
      String(input).includes("/api/logs/history")
        ? Promise.resolve(jsonResponse(200, historyPage))
        : Promise.reject(new TypeError("unexpected " + input)),
    );
    await useLogsStore.getState().loadHistory();
    await useLogsStore.getState().loadHistory();
    expect(useLogsStore.getState().lines).toHaveLength(2); // 500(历史) + 1(直播)
    expect(useLogsStore.getState().hasMore).toBe(false);
  });
});

describe("useLogsStore — 过滤与计数", () => {
  const lines: LogLine[] = [
    { seq: 1, ts: "2026-01-01T00:00:01Z", level: "info", tag: "pg", text: "正常日志" },
    { seq: 2, ts: "2026-01-01T00:00:02Z", level: "warn", tag: "guard", text: "越界拦截" },
    { seq: 3, ts: "2026-01-01T00:00:03Z", level: "error", tag: "planner", text: "规划失败" },
  ];

  it("filterLines:q 匹配 text/tag(大小写不敏感),level 过滤", () => {
    expect(filterLines(lines, "", "all")).toHaveLength(3);
    expect(filterLines(lines, "越界", "all")).toHaveLength(1);
    expect(filterLines(lines, "GUARD", "all")).toHaveLength(1); // tag 命中
    expect(filterLines(lines, "", "warn")).toHaveLength(1);
    expect(filterLines(lines, "", "error")).toHaveLength(1);
    expect(filterLines(lines, "不存在", "all")).toHaveLength(0);
  });

  it("logCounts:总数/warn/error 计数", () => {
    expect(logCounts(lines)).toEqual({ total: 3, warn: 1, error: 1 });
  });

  it("setQ/setLevel 更新过滤条件", () => {
    useLogsStore.getState().setQ("关键词");
    useLogsStore.getState().setLevel("warn");
    const s = useLogsStore.getState();
    expect(s.q).toBe("关键词");
    expect(s.level).toBe("warn");
  });
});
