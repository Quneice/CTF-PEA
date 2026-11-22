// Task 14:漏洞详情页 store 契约测试。
// server 契约已 grep 核实(server/server.go getFinding/patchFinding/generateFindingReport):
// - GET  /api/exploration/findings/{id}[?context_task=] → FindingDTO(id/finding_id/case_id/vulnclass/
//   name/severity/status/summary/evidence/report/report_stale/report_conversation_id/traffic_count/
//   evidence_version/report_evidence_version/task_id/task_description/source_task_id/inherited/assets/ts)
// - PATCH /api/exploration/findings/{id} body {status?|severity?} → 更新后的 FindingDTO
// - POST /api/exploration/findings/{id}/generate-report body {} → 202
//   {queued,agent_key,finding_id,finding_node_id,conversation_id}(异步:reporter 落库后 report 才有值)
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { setApiBase, setApiToken } from "../../lib/api";
import { useFindingDetailStore } from "../useFindingDetailStore";
import {
  parseReproductionSteps,
  reportSection,
  usesStructuredReproduction,
} from "../../components/finding/FindingReproductionPanel";

function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}

const fetchMock = vi.fn<typeof fetch>();

function detailDto(extra: Record<string, unknown> = {}) {
  return {
    id: "42",
    finding_id: "42",
    case_id: "7",
    vulnclass: "sqli",
    name: "联合注入",
    severity: "high",
    status: "confirmed",
    summary: "存在布尔盲注",
    evidence: "payload: id=1' and 1=1",
    report: "## 复现步骤",
    report_stale: true,
    report_conversation_id: 88,
    traffic_count: 3,
    evidence_version: 5,
    report_evidence_version: 4,
    task_id: "9",
    task_description: "门户站点渗透",
    source_task_id: "9",
    inherited: true,
    assets: [{ id: "3", type: "endpoint", label: "GET /item?id=1" }],
    ts: "2026-11-22T08:00:00Z",
    ...extra,
  };
}

beforeEach(() => {
  setApiBase("http://127.0.0.1:18787");
  setApiToken(null);
  vi.stubGlobal("fetch", fetchMock);
  fetchMock.mockReset();
  useFindingDetailStore.getState().reset();
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("useFindingDetailStore.load", () => {
  it("GET /exploration/findings/{id} 并映射 camelCase VM", async () => {
    fetchMock.mockImplementation((input: RequestInfo | URL) => {
      const url = String(input);
      expect(url).toBe("http://127.0.0.1:18787/api/exploration/findings/42");
      return Promise.resolve(jsonResponse(200, detailDto()));
    });
    await useFindingDetailStore.getState().load("42");
    const s = useFindingDetailStore.getState();
    expect(s.loading).toBe(false);
    expect(s.loaded).toBe(true);
    expect(s.error).toBeNull();
    expect(s.finding).toMatchObject({
      id: "42",
      findingId: "42",
      caseId: "7",
      vulnClass: "sqli",
      name: "联合注入",
      severity: "high",
      status: "confirmed",
      summary: "存在布尔盲注",
      evidence: "payload: id=1' and 1=1",
      report: "## 复现步骤",
      reportStale: true,
      reportConversationId: 88,
      trafficCount: 3,
      evidenceVersion: 5,
      reportEvidenceVersion: 4,
      taskId: "9",
      taskDescription: "门户站点渗透",
      sourceTaskId: "9",
      inherited: true,
      ts: "2026-11-22T08:00:00Z",
    });
    expect(s.finding?.assets).toEqual([{ id: "3", type: "endpoint", label: "GET /item?id=1" }]);
  });

  it("带 contextTask 时请求追加 ?context_task=", async () => {
    fetchMock.mockImplementation((input: RequestInfo | URL) => {
      const url = String(input);
      expect(url).toBe("http://127.0.0.1:18787/api/exploration/findings/42?context_task=9");
      return Promise.resolve(jsonResponse(200, detailDto()));
    });
    await useFindingDetailStore.getState().load("42", "9");
    expect(useFindingDetailStore.getState().finding?.sourceTaskId).toBe("9");
  });

  it("404 → error 置文案、finding 为 null、loaded 完成", async () => {
    fetchMock.mockResolvedValue(jsonResponse(404, { error: "finding not found", code: "http_404" }));
    await useFindingDetailStore.getState().load("999");
    const s = useFindingDetailStore.getState();
    expect(s.finding).toBeNull();
    expect(s.loaded).toBe(true);
    expect(s.loading).toBe(false);
    expect(s.error).toBe("finding not found");
  });
});

describe("useFindingDetailStore.patch", () => {
  it("PATCH body {status} 并把更新后的 DTO 回写 finding", async () => {
    fetchMock.mockImplementation((input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = init?.method ?? "GET";
      if (url.endsWith("/api/exploration/findings/42") && method === "GET") {
        return Promise.resolve(jsonResponse(200, detailDto()));
      }
      if (url.endsWith("/api/exploration/findings/42") && method === "PATCH") {
        expect(JSON.parse(String(init?.body))).toEqual({ status: "fixed" });
        return Promise.resolve(jsonResponse(200, detailDto({ status: "fixed", report_stale: false })));
      }
      return Promise.reject(new TypeError("unexpected " + url + " " + method));
    });
    await useFindingDetailStore.getState().load("42");
    const updated = await useFindingDetailStore.getState().patch("42", { status: "fixed" });
    expect(updated?.status).toBe("fixed");
    expect(useFindingDetailStore.getState().finding?.status).toBe("fixed");
    expect(useFindingDetailStore.getState().finding?.reportStale).toBe(false);
    expect(useFindingDetailStore.getState().patchError).toBeNull();
  });

  it("缺 id 或全空 body → 不发请求返回 null", async () => {
    expect(await useFindingDetailStore.getState().patch("", { status: "fixed" })).toBeNull();
    expect(await useFindingDetailStore.getState().patch("42", {})).toBeNull();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("失败 → 返回 null 且 patchError 置服务端文案", async () => {
    fetchMock.mockResolvedValue(jsonResponse(400, { error: "bad status: nope", code: "http_400" }));
    const updated = await useFindingDetailStore.getState().patch("42", { status: "nope" });
    expect(updated).toBeNull();
    expect(useFindingDetailStore.getState().patchError).toBe("bad status: nope");
  });
});

describe("useFindingDetailStore.generateReport", () => {
  it("POST generate-report 并取回 conversation_id", async () => {
    fetchMock.mockImplementation((input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.endsWith("/api/exploration/findings/42/generate-report") && init?.method === "POST") {
        return Promise.resolve(
          jsonResponse(202, { queued: true, agent_key: "reporter", finding_id: 42, finding_node_id: 5, conversation_id: 77 }),
        );
      }
      return Promise.reject(new TypeError("unexpected " + url));
    });
    const convId = await useFindingDetailStore.getState().generateReport("42");
    expect(convId).toBe(77);
    const s = useFindingDetailStore.getState();
    expect(s.generating).toBe(false);
    expect(s.generateError).toBeNull();
    expect(s.reportConversationId).toBe(77);
  });

  it("409(报告 Agent 未启用)→ 返回 null 且 generateError 置文案", async () => {
    fetchMock.mockResolvedValue(jsonResponse(409, { error: "报告 Agent 未启用，请在 Agent 管理中启用 reporter", code: "http_409" }));
    const convId = await useFindingDetailStore.getState().generateReport("42");
    expect(convId).toBeNull();
    expect(useFindingDetailStore.getState().generateError).toBe("报告 Agent 未启用，请在 Agent 管理中启用 reporter");
    expect(useFindingDetailStore.getState().generating).toBe(false);
  });
});

describe("FindingReproductionPanel 报告解析", () => {
  const structured = [
    "# SQL 注入报告",
    "## 概述",
    "参数 id 未做过滤。",
    "## 复现步骤",
    "### 步骤 1.构造payload",
    "```http",
    "GET /item?id=1' HTTP/1.1",
    "```",
    "发送畸形请求。",
    "步骤 2、验证回显",
    "页面出现报错信息。",
    "## 根因分析",
    "拼接 SQL。",
    "## 修复建议",
    "参数化查询。",
  ].join("\n");

  it("usesStructuredReproduction:有复现步骤标题+步骤编号才判定结构化", () => {
    expect(usesStructuredReproduction(structured)).toBe(true);
    expect(usesStructuredReproduction("## 概述\n普通报告,没有步骤编号")).toBe(false);
  });

  it("parseReproductionSteps:按步骤编号切分并剥离报文代码块", () => {
    const steps = parseReproductionSteps(structured, "fallback evidence");
    expect(steps).toHaveLength(2);
    expect(steps[0]).toMatchObject({ number: 1, title: "构造payload" });
    expect(steps[0].body).not.toContain("GET /item");
    expect(steps[0].body).toContain("发送畸形请求。");
    expect(steps[1]).toMatchObject({ number: 2, title: "验证回显" });
    expect(steps[1].body).toContain("页面出现报错信息。");
  });

  it("无结构化步骤时回退单步,body 用 evidence", () => {
    const steps = parseReproductionSteps("## 概述\n没有步骤", "原始证据文本");
    expect(steps).toHaveLength(1);
    expect(steps[0].number).toBe(1);
    expect(steps[0].body).toBe("原始证据文本");
  });

  it("reportSection 提取指定章节", () => {
    expect(reportSection(structured, ["概述"])).toBe("参数 id 未做过滤。");
    expect(reportSection(structured, ["根因分析"])).toBe("拼接 SQL。");
    expect(reportSection(structured, ["最终结果"])).toBe("");
  });
});
