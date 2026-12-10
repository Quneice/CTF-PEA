import { describe, expect, it } from "vitest";
import { parseScopeText, scopeRulesToText } from "../companyScope";

describe("companyScope", () => {
  it("parseScopeText 按行分类 domain/ip/cidr/icp/keyword", () => {
    const rules = parseScopeText(
      "example.com\nhttps://app.example.com/login\n192.168.1.10\n10.0.0.0/8\n京ICP备2026号\n渗透测试关键词",
    );
    expect(rules).toHaveLength(6);
    expect(rules[0]).toEqual({ kind: "domain", value: "example.com" });
    expect(rules[1]).toEqual({ kind: "domain", value: "https://app.example.com/login" });
    expect(rules[2]).toEqual({ kind: "ip", value: "192.168.1.10" });
    expect(rules[3]).toEqual({ kind: "cidr", value: "10.0.0.0/8" });
    expect(rules[4]).toEqual({ kind: "icp", value: "京ICP备2026号" });
    expect(rules[5]).toEqual({ kind: "keyword", value: "渗透测试关键词" });
  });

  it("计划钉子:example.com 与 *.sub.example.com 均识别为 domain,共 2 条", () => {
    const rules = parseScopeText("example.com\n*.sub.example.com");
    expect(rules).toHaveLength(2);
    expect(rules.every((r) => r.kind === "domain")).toBe(true);
    expect(rules[1].value).toBe("*.sub.example.com");
  });

  it("URL 内主机名为 IP 时归一化为 ip 规则(上游语义)", () => {
    expect(parseScopeText("http://1.2.3.4/admin")).toEqual([{ kind: "ip", value: "1.2.3.4" }]);
  });

  it("roundtrip:scopeRulesToText(parseScopeText(x)) === x", () => {
    const x = "example.com\n*.sub.example.com\n10.0.0.0/8\n192.168.1.10";
    expect(scopeRulesToText(parseScopeText(x))).toBe(x);
  });

  it("roundtrip 修剪空白:行首尾空白与空行归一", () => {
    expect(scopeRulesToText(parseScopeText("  example.com  \n\n\tsub.example.com\n"))).toBe(
      "example.com\nsub.example.com",
    );
  });
});
