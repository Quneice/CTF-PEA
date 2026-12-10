import { describe, expect, it } from "vitest";
import { buildFindingChatDraft, type FindingChatAsset } from "../findingChat";

// 草稿契约(2026-12-04 设计):提及 token 形如 @[漏洞#ID 名称],server 端
// chat_mentions.go 正则 `@\[(finding|漏洞)#([0-9]+)(?: [^\]\r\n]*)?\]` 可解析;
// name 为空时 token 不带标题;endpoint/parameter 存在时附目标行;指令段固定。
describe("buildFindingChatDraft", () => {
  it("带名称/端点/参数的完整草稿", () => {
    const draft = buildFindingChatDraft(42, "SQL 注入-订单查询", "https://x.example.com/api/orders", "id");
    expect(draft).toContain("@[漏洞#42 SQL 注入-订单查询]");
    expect(draft).toContain("复现确认漏洞真实性");
    expect(draft).toContain("目标端点:https://x.example.com/api/orders");
    expect(draft).toContain("参数:id");
  });

  it("name 为空时提及 token 不带标题段", () => {
    const draft = buildFindingChatDraft(7, "", "", "");
    expect(draft).toContain("@[漏洞#7]");
    expect(draft).not.toContain("目标端点");
  });

  it("token 中的名称不得包含换行或右括号(防提及正则截断)", () => {
    const draft = buildFindingChatDraft(9, "坏标题\n换行]注 入", "", "");
    const tokenLine = draft.split("\n")[0]!;
    expect(tokenLine.startsWith("@[漏洞#9")).toBe(true);
    expect(tokenLine.endsWith("]")).toBe(true);
    expect(tokenLine.split("\n").length).toBe(1);
  });
});

describe("buildFindingChatDraft 资产目标与授权声明", () => {
  const assets: FindingChatAsset[] = [
    { label: "sfs.zyai.cc", type: "root_domain" },
    { label: "47.99.1.152", type: "ip" },
  ];

  it("列出关联资产并带显式授权声明(拉回对话根因修复)", () => {
    const draft = buildFindingChatDraft(42, "任意文件读", "https://sfs.zyai.cc/h", "f", assets);
    expect(draft).toContain("已授权目标");
    expect(draft).toContain("sfs.zyai.cc");
    expect(draft).toContain("47.99.1.152");
    expect(draft).toContain("授权声明");
    expect(draft).toContain("执行实测");
  });

  it("无资产时不渲染资产清单段(回退提及记录措辞)", () => {
    const draft = buildFindingChatDraft(42, "x", "", "", []);
    expect(draft).not.toContain("已授权目标");
    expect(draft).toContain("提及记录");
  });
});
