/** 漏洞 → 对话页草稿(2026-12-04 finding-to-chat 设计)。
 * 提及 token 形如 @[漏洞#ID 名称],server 端 chat_mentions.go 正则解析后给 AI
 * 注入漏洞详情 + 关联资产 + 三层资产拓扑;名称里的 ]/换行会截断提及正则,先消毒。 */
export function buildFindingChatDraft(
  findingId: string | number,
  name: string,
  endpoint: string,
  parameter: string,
): string {
  const safeName = (name ?? "")
    .replace(/[\r\]\n]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  const token = safeName ? `@[漏洞#${findingId} ${safeName}]` : `@[漏洞#${findingId}]`;
  const lines = [
    token,
    "请继续深入测试这条漏洞:结合引用中的证据、关联资产与资产拓扑,先复现确认真实性,再评估可利用性与影响范围,必要时升级利用,并汇报每一步结果。",
  ];
  if (endpoint) {
    lines.push(`目标端点:${endpoint}${parameter ? `(参数:${parameter})` : ""}`);
  }
  return lines.join("\n");
}
