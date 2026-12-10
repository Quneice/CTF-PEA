// 资产级拦截规则(端点隔离)与工具拦截范围测试 + 资产草稿纯函数 / groupScopeTools。
// 契约与桩见 interceptTestUtils.ts 头注释。
import { describe, expect, it } from "vitest";
import {
  defaultAssetRuleDraft,
  groupScopeTools,
  validateAssetDraft,
  type AssetRuleDraft,
} from "../../intercept/interceptDomain";
import type { ToolInfo } from "../../tools/toolsDomain";
import { useInterceptConfigStore } from "../../useInterceptConfigStore";
import {
  assetRuleDto,
  bodyOf,
  deferredResponse,
  fetchMock,
  jsonResponse,
  mockAssetRoutes,
  reqOf,
  ruleDto,
  setupInterceptStore,
} from "./interceptTestUtils";

setupInterceptStore();

describe("资产级拦截规则", () => {
  it("loadAssetRules 只打 /api/asset-intercept/rules,不碰全局规则端点", async () => {
    mockAssetRoutes([assetRuleDto(), assetRuleDto({ id: 8, kind: "cidr", pattern: "192.168.0.0/16", builtin: true, enabled: false })]);
    await useInterceptConfigStore.getState().loadAssetRules();
    const s = useInterceptConfigStore.getState();
    expect(s.assetLoading).toBe(false);
    expect(fetchMock.mock.calls.every((c) => String(c[0]).includes("/api/asset-intercept/"))).toBe(true);
    expect(s.assetRules[0]).toMatchObject({
      id: 7,
      enabled: true,
      kind: "fuzzy_domain",
      pattern: ".gov.cn",
      note: "政府域名放行提示",
      builtin: false,
    });
    expect(s.assetRules[1]).toMatchObject({ id: 8, kind: "cidr", builtin: true, enabled: false });
  });

  it("saveAssetRule 新建:POST body {enabled,kind,pattern(trim),note}", async () => {
    mockAssetRoutes([]);
    const draft: AssetRuleDraft = { enabled: true, kind: "exact_ip", pattern: "  203.0.113.10  ", note: "内网跳板" };
    const ok = await useInterceptConfigStore.getState().saveAssetRule(null, draft);
    expect(ok).toBe(true);
    expect(reqOf(0)).toEqual({ method: "POST", url: "http://x/api/asset-intercept/rules" });
    expect(bodyOf(0)).toEqual({ enabled: true, kind: "exact_ip", pattern: "203.0.113.10", note: "内网跳板" });
    expect(reqOf(1).method).toBe("GET"); // 重拉
  });

  it("saveAssetRule 编辑:PUT /api/asset-intercept/rules/{id}", async () => {
    mockAssetRoutes();
    const ok = await useInterceptConfigStore.getState().saveAssetRule(7, {
      enabled: false,
      kind: "cidr",
      pattern: "10.0.0.0/8",
      note: "内网段",
    });
    expect(ok).toBe(true);
    expect(reqOf(0)).toEqual({ method: "PUT", url: "http://x/api/asset-intercept/rules/7" });
    expect(bodyOf(0)).toEqual({ enabled: false, kind: "cidr", pattern: "10.0.0.0/8", note: "内网段" });
  });

  it("saveAssetRule 校验:pattern 必填 / cidr 缺掩码不发请求", async () => {
    mockAssetRoutes();
    const noPattern = await useInterceptConfigStore.getState().saveAssetRule(null, {
      ...defaultAssetRuleDraft(),
      pattern: "   ",
    });
    expect(noPattern).toBe(false);
    expect(useInterceptConfigStore.getState().assetError).toBe("匹配内容不能为空");
    const badCidr = await useInterceptConfigStore.getState().saveAssetRule(null, {
      ...defaultAssetRuleDraft(),
      kind: "cidr",
      pattern: "192.168.0.0",
    });
    expect(badCidr).toBe(false);
    expect(useInterceptConfigStore.getState().assetError).toContain("网段");
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("deleteAssetRule / toggleAssetRule 走资产端点", async () => {
    mockAssetRoutes([assetRuleDto(), assetRuleDto({ id: 8, kind: "exact_ip", pattern: "10.0.0.5", note: "内网" })]);
    const s = useInterceptConfigStore.getState();
    await s.loadAssetRules();
    const before = fetchMock.mock.calls.length;
    expect(await s.deleteAssetRule(7)).toBe(true);
    expect(reqOf(before)).toEqual({ method: "DELETE", url: "http://x/api/asset-intercept/rules/7" });
    expect(reqOf(before + 1).method).toBe("GET");
    expect(useInterceptConfigStore.getState().assetRules.map((r) => r.id)).toEqual([8]); // 删除后重拉消失

    const beforeToggle = fetchMock.mock.calls.length;
    expect(await s.toggleAssetRule(useInterceptConfigStore.getState().assetRules[0])).toBe(true);
    expect(reqOf(beforeToggle)).toEqual({ method: "POST", url: "http://x/api/asset-intercept/rules/8/toggle" });
    expect(bodyOf(beforeToggle)).toEqual({ enabled: false });
    expect(reqOf(beforeToggle + 1).method).toBe("GET");
    // 整个测试期间零次全局规则端点
    expect(fetchMock.mock.calls.some((c) => String(c[0]).includes("/api/intercept/rules"))).toBe(false);
  });

  it("资产域与全局域互不串扰:两套端点各自独立加载", async () => {
    const rules = [ruleDto()];
    const assets = [assetRuleDto()];
    fetchMock.mockImplementation((input: RequestInfo | URL) => {
      const path = String(input).split("?")[0];
      if (path === "http://x/api/intercept/rules") return Promise.resolve(jsonResponse(200, { rules }));
      if (path === "http://x/api/asset-intercept/rules") return Promise.resolve(jsonResponse(200, { rules: assets }));
      return Promise.reject(new Error(`未匹配的请求: ${path}`));
    });
    const s = useInterceptConfigStore.getState();
    await Promise.all([s.loadRules(), s.loadAssetRules()]);
    expect(useInterceptConfigStore.getState().rules[0].name).toBe("禁止 rm -rf");
    expect(useInterceptConfigStore.getState().assetRules[0].pattern).toBe(".gov.cn");
  });

  it("过期守卫:资产/工具范围两域的慢旧响应均被丢弃(合并竞速用例)", async () => {
    const assetGate = deferredResponse();
    const scopeGate = deferredResponse();
    const assetQueue: Promise<Response>[] = [assetGate.promise];
    const scopeQueue: Promise<Response>[] = [scopeGate.promise];
    fetchMock.mockImplementation((input: RequestInfo | URL) => {
      const path = String(input).split("?")[0];
      if (path === "http://x/api/asset-intercept/rules") {
        const next = assetQueue.shift();
        if (next) return next;
        return Promise.resolve(jsonResponse(200, { rules: [assetRuleDto({ id: 9, pattern: "新资产" })] }));
      }
      if (path === "http://x/api/intercept/tool-config") {
        const next = scopeQueue.shift();
        if (next) return next;
        return Promise.resolve(jsonResponse(200, { enabled_tools: ["New"] }));
      }
      return Promise.reject(new Error(`未匹配的请求: ${path}`));
    });
    const s = useInterceptConfigStore.getState();

    // 资产域:旧慢响应不覆盖新结果
    const staleAsset = s.loadAssetRules();
    const freshAsset = s.loadAssetRules();
    await freshAsset;
    expect(useInterceptConfigStore.getState().assetRules[0].pattern).toBe("新资产");
    assetGate.resolve(jsonResponse(200, { rules: [assetRuleDto({ id: 1, pattern: "旧资产" })] }));
    await staleAsset;
    expect(useInterceptConfigStore.getState().assetRules[0].pattern).toBe("新资产");
    expect(useInterceptConfigStore.getState().assetError).toBeNull();

    // 工具范围域:同门
    const staleScope = s.loadScope();
    const freshScope = s.loadScope();
    await freshScope;
    expect(useInterceptConfigStore.getState().scopeTools).toEqual(["New"]);
    scopeGate.resolve(jsonResponse(200, { enabled_tools: ["Old"] }));
    await staleScope;
    expect(useInterceptConfigStore.getState().scopeTools).toEqual(["New"]);
    expect(useInterceptConfigStore.getState().scopeError).toBeNull();
  });
});

describe("工具拦截范围", () => {
  it("loadScope:GET /api/intercept/tool-config → enabled_tools", async () => {
    fetchMock.mockImplementation((input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith("/api/intercept/tool-config")) {
        return Promise.resolve(jsonResponse(200, { enabled_tools: ["Bash", "Write", "web_search"] }));
      }
      return Promise.reject(new Error(`未匹配的请求: ${url}`));
    });
    await useInterceptConfigStore.getState().loadScope();
    expect(useInterceptConfigStore.getState().scopeTools).toEqual(["Bash", "Write", "web_search"]);
    expect(useInterceptConfigStore.getState().scopeLoading).toBe(false);
  });

  it("saveScope:PUT body {enabled_tools};空数组也显式提交 []", async () => {
    fetchMock.mockImplementation((input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = (init?.method ?? "GET").toUpperCase();
      if (url.endsWith("/api/intercept/tool-config") && method === "PUT") {
        return Promise.resolve(jsonResponse(200, { ok: true }));
      }
      if (url.endsWith("/api/intercept/tool-config")) {
        return Promise.resolve(jsonResponse(200, { enabled_tools: ["Bash"] }));
      }
      return Promise.reject(new Error(`未匹配的请求: ${method} ${url}`));
    });
    await useInterceptConfigStore.getState().saveScope(["Bash", "Write"]);
    expect(reqOf(0)).toEqual({ method: "PUT", url: "http://x/api/intercept/tool-config" });
    expect(bodyOf(0)).toEqual({ enabled_tools: ["Bash", "Write"] });
    expect(useInterceptConfigStore.getState().scopeTools).toEqual(["Bash", "Write"]); // 本地同步,免重拉

    await useInterceptConfigStore.getState().saveScope([]);
    expect(bodyOf(1)).toEqual({ enabled_tools: [] });
    expect(useInterceptConfigStore.getState().scopeTools).toEqual([]);
  });

  it("saveScope 失败落地错误且不改本地", async () => {
    fetchMock.mockImplementation(() => Promise.resolve(jsonResponse(500, { error: "scope broken" })));
    const ok = await useInterceptConfigStore.getState().saveScope(["Bash"]);
    expect(ok).toBe(false);
    expect(useInterceptConfigStore.getState().scopeError).toBe("scope broken");
    expect(useInterceptConfigStore.getState().scopeTools).toEqual([]);
  });
});

describe("资产草稿纯函数 / groupScopeTools", () => {
  it("defaultAssetRuleDraft 对齐上游默认(fuzzy_domain)", () => {
    expect(defaultAssetRuleDraft()).toEqual({ enabled: true, kind: "fuzzy_domain", pattern: "", note: "" });
  });

  it("validateAssetDraft:pattern 必填 / cidr 轻校验 / exact_ip 交服务端", () => {
    expect(validateAssetDraft({ ...defaultAssetRuleDraft(), pattern: "x" })).toBe("");
    expect(validateAssetDraft({ ...defaultAssetRuleDraft(), pattern: "" })).toBe("匹配内容不能为空");
    expect(validateAssetDraft({ ...defaultAssetRuleDraft(), kind: "cidr", pattern: "192.168.0.0/16" })).toBe("");
    expect(validateAssetDraft({ ...defaultAssetRuleDraft(), kind: "cidr", pattern: "192.168.0.0" })).toContain("网段");
    // exact_ip 格式校验交给服务端(net.ParseIP),前端不拦
    expect(validateAssetDraft({ ...defaultAssetRuleDraft(), kind: "exact_ip", pattern: "not-an-ip" })).toBe("");
  });

  it("groupScopeTools:SDK 执行/写入组前置,DB 工具去 SDK 键后按 内置/自定义 分组", () => {
    const groups = groupScopeTools([
      { key: "Bash", system: true, description: "db 版 Bash(应被 SDK 组去重)", kind: "builtin" },
      { key: "traffic_search", system: true, description: "流量检索", kind: "builtin" },
      { key: "my_tool", system: false, description: "自定义", kind: "http" },
    ]);
    expect(groups.map((g) => g.label)).toEqual(["SDK 执行类", "SDK 写入类", "内置工具", "自定义工具"]);
    expect(groups[0].tools.map((t) => t.key)).toContain("Bash");
    expect(groups[0].tools.map((t) => t.key)).not.toContain("Write");
    expect(groups[1].tools.map((t) => t.key)).toEqual(["Write", "Edit", "MultiEdit"]);
    expect(groups[2].tools.map((t) => t.key)).toEqual(["traffic_search"]); // Bash 已被 SDK 组覆盖
    expect(groups[3].tools.map((t) => t.key)).toEqual(["my_tool"]);
    // 空分组被滤掉
    const onlyCustom = groupScopeTools([{ key: "t1", system: false, description: "", kind: "http" }]);
    expect(onlyCustom.map((g) => g.label)).toEqual(["SDK 执行类", "SDK 写入类", "自定义工具"]);
  });

  it("groupScopeTools 兼容 useToolsStore.items(ToolInfo 全字段)", () => {
    const info: ToolInfo = {
      key: "k1",
      system: true,
      description: "d",
      kind: "builtin",
      schema: null,
      agents: [],
      enabled: true,
      exec: null,
      deferred: false,
      calls: 0,
    };
    const groups = groupScopeTools([info]); // ToolInfo 结构兼容 ScopeTool,直接传入
    expect(groups.some((g) => g.tools.some((t) => t.key === "k1"))).toBe(true);
  });
});
