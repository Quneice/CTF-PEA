import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useTaskReportStore } from "../useTaskReportStore";

// /api/report 返回 text/markdown(非 JSON 信封),store 必须按原文取 text。
function textResponse(status: number, body: string, contentType = "text/markdown; charset=utf-8"): Response {
  return new Response(body, { status, headers: { "Content-Type": contentType } });
}

const fetchMock = vi.fn<typeof fetch>();

beforeEach(() => {
  vi.stubGlobal("fetch", fetchMock);
  fetchMock.mockReset();
  useTaskReportStore.getState().reset();
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("useTaskReportStore.load(报告拉取)", () => {
  it("GET /api/report?task=<id> 且原文保存 markdown", async () => {
    fetchMock.mockResolvedValue(textResponse(200, "# CTF-PENTEST 渗透测试报告\n\n## 关键发现\n- [高] SQL 注入"));
    await useTaskReportStore.getState().load("7");
    expect(String(fetchMock.mock.calls[0][0])).toBe("/api/report?task=7");
    const s = useTaskReportStore.getState();
    expect(s.taskId).toBe("7");
    expect(s.text).toBe("# CTF-PENTEST 渗透测试报告\n\n## 关键发现\n- [高] SQL 注入");
    expect(s.loading).toBe(false);
    expect(s.error).toBeNull();
  });

  it("任务 id 进入查询串需编码", async () => {
    fetchMock.mockResolvedValue(textResponse(200, "# r"));
    await useTaskReportStore.getState().load("a b");
    expect(String(fetchMock.mock.calls[0][0])).toBe("/api/report?task=a%20b");
  });

  it("非 2xx → error 取后端 error 字段,text 清空", async () => {
    fetchMock.mockResolvedValue(textResponse(404, JSON.stringify({ error: "no active task", code: "http_404" }), "application/json"));
    await useTaskReportStore.getState().load("404");
    const s = useTaskReportStore.getState();
    expect(s.error).toBe("no active task");
    expect(s.text).toBe("");
    expect(s.loading).toBe(false);
  });

  it("网络失败 → error 兜底文案", async () => {
    fetchMock.mockRejectedValue(new TypeError("network down"));
    await useTaskReportStore.getState().load("7");
    expect(useTaskReportStore.getState().error).toBeTruthy();
  });
});
