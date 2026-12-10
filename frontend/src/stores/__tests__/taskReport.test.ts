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

function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}

describe("报告生成中与手动重新生成", () => {
  afterEach(() => {
    useTaskReportStore.getState().reset();
  });

  it("load 遇 {status:generating} → generating=true 并轮询到 markdown", async () => {
    fetchMock
      .mockResolvedValueOnce(jsonResponse(200, { status: "generating" }))
      .mockResolvedValueOnce(textResponse(200, "# 生成好的报告"));
    await useTaskReportStore.getState().load("7");
    expect(useTaskReportStore.getState().generating).toBe(true);
    await vi.waitFor(() => {
      expect(useTaskReportStore.getState().generating).toBe(false);
    });
    expect(useTaskReportStore.getState().text).toBe("# 生成好的报告");
  });

  it("generate() POST /api/tasks/{id}/report/generate 并轮询取回结果", async () => {
    fetchMock
      .mockResolvedValueOnce(jsonResponse(200, { status: "generating" }))
      .mockResolvedValueOnce(textResponse(200, "# 重新生成的报告"));
    await useTaskReportStore.getState().generate("7");
    const [url, init] = fetchMock.mock.calls[0];
    expect(String(url)).toBe("/api/tasks/7/report/generate");
    expect((init as RequestInit).method).toBe("POST");
    await vi.waitFor(() => {
      expect(useTaskReportStore.getState().text).toBe("# 重新生成的报告");
    });
  });

  it("generate() 409 → error 提示且不轮询", async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse(409, { error: "任务尚未结束；报告将在任务结束后自动生成" }));
    await useTaskReportStore.getState().generate("7");
    const s = useTaskReportStore.getState();
    expect(s.error).toContain("任务尚未结束");
    expect(fetchMock.mock.calls.length).toBe(1);
  });
});
