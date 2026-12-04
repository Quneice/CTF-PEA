# 漏洞拉回对话继续测试 设计(小改动)

日期:2026-12-04
状态:已批准(预填草稿,不自动发送)

## 意图

漏洞发现页的漏洞无法便捷地带上下文进入对话页继续测试:现有 AI 对话从零开始,不知道漏洞的任何信息,手动粘贴上下文不现实。后端 `@[漏洞#ID]` 提及机制已存在(server/chat_mentions.go:解析提及 → GetFinding + 关联资产 + 三层资产拓扑注入 AI 上下文),缺的只是入口与预填。

## 决策

- **预填草稿,不自动发送**(用户明确选择):pentest agent 带交互式 shell,自动发送风险不可控;草稿允许用户改指令
- 默认 agent:**pentest(渗透测试,独立渗透 agent)**——chat 驱动、交互 shell 默认开,适合继续上手测试;agent 不存在时回退列表第一个
- 纯前端改动,后端零改动

## 设计

1. **FindingsPage 行内**:操作列加「对话」图标按钮 → `navigate('/chat?finding={id}&agent=pentest')`
2. **FindingDetailPage 头部**:同款按钮(与状态更新按钮并列)
3. **ChatPage**:挂载时读 `?finding=&agent=` → `GET /api/exploration/findings/{id}` 拉详情 → 预填 `input` 草稿 + `draftAgent`;草稿模板 = `@[漏洞#ID 名称]` 提及 token + 深入测试指令(复现确认→评估影响→汇报);详情拉取失败时回退仅提及 token;处理一次后清掉 URL 参数(避免切页签回来重复预填)
4. 预填依赖既有机制:懒建会话(server conversation route)、提及解析、pentest agent 种子——全部已存在

## 非目标

- 不做会话与漏洞的服务端关联(会话列表按漏洞过滤)——提及 token 已承载上下文,留作后续
- 不自动发送、不改提及解析
