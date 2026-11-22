// 全局拦截规则域测试(CRUD / toggle / 校验 / 错误落地)+ 规则草稿纯函数。
// 契约与桩见 interceptTestUtils.ts 头注释。
import { describe, expect, it } from "vitest";
import {
  defaultRuleDraft,
  regexNeedsGoSyntax,
  validateRuleDraft,
  type RuleDraft,
} from "../../intercept/interceptDomain";
import { useInterceptConfigStore } from "../../useInterceptConfigStore";
import {
  bodyOf,
  deferredResponse,
  fetchMock,
  jsonResponse,
  mockRuleRoutes,
  reqOf,
  ruleDto,
  setupInterceptStore,
} from "./interceptTestUtils";

setupInterceptStore();

describe("拦截规则域", () => {
  it("loadRules 映射 snake_case → camelCase(含 timeout 域)", async () => {
    mockRuleRoutes([
      ruleDto(),
      ruleDto({
        id: 4,
        name: "放行只读",
        enabled: false,
        priority: 0,
        match_target: "tool_name",
        match_type: "regex",
        pattern: "^Read$",
        action: "ask",
        message: "",
        timeout_enabled: false,
        timeout_seconds: 30,
        timeout_action: "allow",
      }),
    ]);
    await useInterceptConfigStore.getState().loadRules();
    const s = useInterceptConfigStore.getState();
    expect(s.rulesLoading).toBe(false);
    expect(s.rulesError).toBeNull();
    expect(s.rules).toHaveLength(2);
    expect(s.rules[0]).toMatchObject({
      id: 3,
      name: "禁止 rm -rf",
      enabled: true,
      priority: 10,
      matchTarget: "tool_input",
      matchType: "string",
      pattern: "rm -rf",
      action: "deny",
      message: "危险删除命令",
      timeoutEnabled: true,
      timeoutSeconds: 60,
      timeoutAction: "deny",
      createdAt: "2026-11-20T10:00:00Z",
    });
    expect(s.rules[1]).toMatchObject({
      id: 4,
      matchTarget: "tool_name",
      matchType: "regex",
      action: "ask",
      timeoutEnabled: false,
      timeoutAction: "allow",
    });
  });

  it("loadRules 失败落地中文错误", async () => {
    fetchMock.mockImplementation(() => Promise.resolve(jsonResponse(500, { error: "db broken" })));
    await useInterceptConfigStore.getState().loadRules();
    expect(useInterceptConfigStore.getState().rulesError).toBe("db broken");
    expect(useInterceptConfigStore.getState().rules).toEqual([]);
  });

  it("saveRule 新建:POST snake_case 全字段,成功后重拉列表", async () => {
    mockRuleRoutes([]);
    const draft: RuleDraft = {
      ...defaultRuleDraft(),
      name: "禁 Bash",
      priority: 5,
      matchTarget: "tool_name",
      matchType: "regex",
      pattern: "^Bash$",
      action: "ask",
      message: "需要人工确认",
      timeoutEnabled: true,
      timeoutSeconds: 45,
      timeoutAction: "allow",
    };
    const ok = await useInterceptConfigStore.getState().saveRule(null, draft);
    expect(ok).toBe(true);
    expect(reqOf(0)).toEqual({ method: "POST", url: "http://x/api/intercept/rules" });
    expect(bodyOf(0)).toEqual({
      name: "禁 Bash",
      enabled: true,
      priority: 5,
      match_target: "tool_name",
      match_type: "regex",
      pattern: "^Bash$",
      action: "ask",
      message: "需要人工确认",
      timeout_enabled: true,
      timeout_seconds: 45,
      timeout_action: "allow",
    });
    // 成功后回拉(第 2 次请求是 GET 列表)
    expect(reqOf(1).method).toBe("GET");
    expect(useInterceptConfigStore.getState().rulesError).toBeNull();
  });

  it("saveRule 编辑:PUT /api/intercept/rules/{id}", async () => {
    mockRuleRoutes();
    const draft: RuleDraft = { ...defaultRuleDraft(), name: "改名", pattern: "x" };
    const ok = await useInterceptConfigStore.getState().saveRule(3, draft);
    expect(ok).toBe(true);
    expect(reqOf(0)).toEqual({ method: "PUT", url: "http://x/api/intercept/rules/3" });
    expect(bodyOf(0).name).toBe("改名");
  });

  it("saveRule 客户端校验:名称/匹配内容必填,不发请求", async () => {
    mockRuleRoutes();
    const noName = await useInterceptConfigStore.getState().saveRule(null, { ...defaultRuleDraft(), name: "  " });
    expect(noName).toBe(false);
    expect(useInterceptConfigStore.getState().rulesError).toBe("规则名称不能为空");
    const noPattern = await useInterceptConfigStore.getState().saveRule(null, {
      ...defaultRuleDraft(),
      name: "有名字",
      pattern: " ",
    });
    expect(noPattern).toBe(false);
    expect(useInterceptConfigStore.getState().rulesError).toBe("匹配内容不能为空");
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("saveRule 服务端 400 透出中文错误", async () => {
    fetchMock.mockImplementation(() => Promise.resolve(jsonResponse(400, { error: "pattern 不是有效正则：((" })));
    const ok = await useInterceptConfigStore.getState().saveRule(null, { ...defaultRuleDraft(), name: "n", pattern: "((" });
    expect(ok).toBe(false);
    expect(useInterceptConfigStore.getState().rulesError).toBe("pattern 不是有效正则：((");
  });

  it("deleteRule:DELETE 后重拉,列表消失", async () => {
    mockRuleRoutes([ruleDto(), ruleDto({ id: 4, name: "另一条" })]);
    const s = useInterceptConfigStore.getState();
    await s.loadRules();
    expect(useInterceptConfigStore.getState().rules).toHaveLength(2);
    const before = fetchMock.mock.calls.length;
    const ok = await useInterceptConfigStore.getState().deleteRule(3);
    expect(ok).toBe(true);
    expect(reqOf(before)).toEqual({ method: "DELETE", url: "http://x/api/intercept/rules/3" });
    expect(reqOf(before + 1).method).toBe("GET");
    expect(useInterceptConfigStore.getState().rules.map((r) => r.id)).toEqual([4]);
  });

  it("toggleRule:POST 独立 toggle 路由 body {enabled}", async () => {
    mockRuleRoutes([ruleDto()]);
    const s = useInterceptConfigStore.getState();
    await s.loadRules();
    const before = fetchMock.mock.calls.length;
    const ok = await s.toggleRule(useInterceptConfigStore.getState().rules[0]);
    expect(ok).toBe(true);
    expect(reqOf(before)).toEqual({ method: "POST", url: "http://x/api/intercept/rules/3/toggle" });
    expect(bodyOf(before)).toEqual({ enabled: false });
    expect(reqOf(before + 1).method).toBe("GET"); // 成功后重拉
  });

  it("toggleRule 失败不重拉并落地错误", async () => {
    mockRuleRoutes();
    const s = useInterceptConfigStore.getState();
    await s.loadRules();
    fetchMock.mockImplementation((input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith("/toggle")) return Promise.resolve(jsonResponse(500, { error: "toggle broken" }));
      return Promise.resolve(jsonResponse(200, { rules: [ruleDto()] }));
    });
    const before = fetchMock.mock.calls.length;
    const ok = await s.toggleRule(useInterceptConfigStore.getState().rules[0]);
    expect(ok).toBe(false);
    expect(useInterceptConfigStore.getState().rulesError).toBe("toggle broken");
    expect(fetchMock.mock.calls.length).toBe(before + 1); // 仅 toggle 一次,无重拉
  });

  it("连续两次 loadRules:慢的旧响应被丢弃,不覆盖新状态", async () => {
    const gate = deferredResponse();
    const queue: Promise<Response>[] = [gate.promise]; // 首个请求挂起,其余立即快响应
    fetchMock.mockImplementation(() => {
      const next = queue.shift();
      if (next) return next;
      return Promise.resolve(jsonResponse(200, { rules: [ruleDto({ id: 9, name: "新响应" })] }));
    });
    const stale = useInterceptConfigStore.getState().loadRules();
    const fresh = useInterceptConfigStore.getState().loadRules();
    await fresh;
    expect(useInterceptConfigStore.getState().rules[0].name).toBe("新响应");
    expect(useInterceptConfigStore.getState().rulesLoading).toBe(false);

    gate.resolve(jsonResponse(200, { rules: [ruleDto({ id: 1, name: "旧响应" })] }));
    await stale;
    // 过期守卫:慢的旧响应不落地(成功/错误两路同门)
    expect(useInterceptConfigStore.getState().rules[0].name).toBe("新响应");
    expect(useInterceptConfigStore.getState().rulesError).toBeNull();
    expect(useInterceptConfigStore.getState().rulesLoading).toBe(false);
  });
});

describe("规则草稿纯函数", () => {
  it("defaultRuleDraft 对齐上游默认(deny / 工具名 / 字符串 / 超时 60s)", () => {
    expect(defaultRuleDraft()).toEqual({
      name: "",
      enabled: true,
      priority: 0,
      matchTarget: "tool_name",
      matchType: "string",
      pattern: "",
      action: "deny",
      message: "",
      timeoutEnabled: true,
      timeoutSeconds: 60,
      timeoutAction: "deny",
    });
  });

  it("validateRuleDraft:名称/匹配内容必填", () => {
    expect(validateRuleDraft({ ...defaultRuleDraft(), name: "n", pattern: "p" })).toBe("");
    expect(validateRuleDraft({ ...defaultRuleDraft(), name: "", pattern: "p" })).toBe("规则名称不能为空");
    expect(validateRuleDraft({ ...defaultRuleDraft(), name: "n", pattern: "" })).toBe("匹配内容不能为空");
  });

  it("regexNeedsGoSyntax:JS 解析失败提示可能是 Go 语法(仅警告不拦截)", () => {
    expect(regexNeedsGoSyntax("^Bash$")).toBe(false);
    expect(regexNeedsGoSyntax("")).toBe(false);
    expect(regexNeedsGoSyntax("(?i)rm\\s+-rf")).toBe(true); // JS 不认内联 flag,Go RE2 合法
    expect(regexNeedsGoSyntax("(((")).toBe(true); // 两端都非法 → 仍交服务端终判,但先警示
  });
});
