/** 漏洞 → 对话页草稿(2026-12-04 finding-to-chat 设计;同日根因修复升级)。
 * 提及 token 形如 @[漏洞#ID 名称],server 端 chat_mentions.go 正则解析后给 AI
 * 注入漏洞详情 + 关联资产 + 三层资产拓扑;名称里的 ]/换行会截断提及正则,先消毒。
 * assets 非空时显式列出关联资产目标并附授权声明——否则快照附言「仅凭引用不代表
 * 授权」会压制备好的测试指令,AI 只分析不动手(拉回对话根因)。 */
export interface FindingChatAsset {
  label: string;
  type: string;
}

export function buildFindingChatDraft(
  findingId: string | number,
  name: string,
  endpoint: string,
  parameter: string,
  assets: FindingChatAsset[] = [],
): string {
  const safeName = (name ?? "")
    .replace(/[\r\]\n]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  const token = safeName ? `@[漏洞#${findingId} ${safeName}]` : `@[漏洞#${findingId}]`;
  const lines: string[] = [token];
  if (assets.length > 0) {
    lines.push("【授权声明】本次对话由用户在漏洞页点击「拉回对话页测试」主动发起:已授权对下列漏洞关联资产执行实测(HTTP 请求/命令执行/验证利用),这是本次对话的直接任务,不适用「引用仅作参考」的限制。");
    lines.push("已授权目标(漏洞关联资产):");
    for (const a of assets) {
      lines.push(`- ${a.label}(${a.type})`);
    }
  } else {
    lines.push("测试范围以提及记录中的关联资产为准。");
  }
  lines.push(
    "请按以下步骤执行:①结合引用证据复现确认漏洞真实性;②评估可利用性与影响范围,必要时升级利用;③汇报每一步结果与结论。",
  );
  if (endpoint) {
    lines.push(`目标端点:${endpoint}${parameter ? `(参数:${parameter})` : ""}`);
  }
  return lines.join("\n");
}
