# 会话发送前强制绑定任务 设计（小改动）

日期：2026-12-11
状态：已批准，已实现（2026-12-11）
基线分支：`feat/asset-model-normalization`（绑定能力来自提交 `2849607`）

## 意图

自由对话页（`/chat`）的会话此前不携带任务上下文，Agent 调用 `record_fact` / `report_finding` 时会返回「需要任务上下文（探索图）」。基线分支的 `2849607` 已实现会话级任务绑定：`conversations.task_id` 持久化、`PATCH /api/conversations/{id}/task`、对话头部与草稿态任务下拉、会话列表「任务 #id」徽标，以及运行轮次时按任务注入探索图与任务域工具。

但绑定目前仍是可选项：用户经常在未绑定状态下直接发送，问题依旧复现。本次要补的是发送门禁——**未绑定任务时，发送消息必须先在弹窗中选择一个任务；绑定成功后自动继续本次发送**。

## 决策（已与用户确认）

- 拦截强度：强制绑定后才能发送，不提供「仍然发送」。
- 交互形式：发送时弹窗，弹窗内直接选择任务；确认后立即绑定并继续发送。
- 绑定粒度：任务级。不做 intent 级绑定——`record_fact` 的 `intent_id` 仍由模型按任务探索图传入。

## 设计

### 发送门禁（`frontend/src/pages/ChatPage.tsx`）

所有门禁收敛到 `doSend`，发送动作抽出为可传任务 id 的 `performSend(taskId)`：

1. 草稿态（`activeId == null`）：`draftTaskId` 为空 → 打开绑定弹窗；确认后以所选 `taskId` 创建会话并发送首条消息（不先建一个空会话）。
2. 会话态：`active.taskId` 为空 → 打开绑定弹窗；确认后调用 `setConversationTask`（`PATCH /api/conversations/{id}/task`），成功后再发送。绑定失败则弹窗保持打开并展示失败原因。
3. 已绑定：行为不变，直接发送。
4. 取消 / 点遮罩关闭：不发送、不清空输入、不创建会话。

### 绑定弹窗

- 复用 `components/common/Modal`，标题「发送前绑定任务」。
- 说明文案：该会话尚未绑定任务，`record_fact` / `report_finding` 等任务域工具将无法写回探索图。
- 任务下拉使用原生 `<select aria-label="选择要绑定的任务">`，选项来自 `useTasksStore`，标签复用现有 `taskLabel`（`#id · 名称/描述`）。
- 打开弹窗时刷新一次任务列表；加载中禁用确认。
- 无任务可选时禁用确认，提示先到任务页创建任务。
- 确认按钮文案「绑定并发送」；绑定/发送进行中禁用按钮与关闭。
- 草稿态与头部下拉的「不绑定任务」文案改为「未绑定（发送时将提示）」，避免与强制门禁矛盾。

## 非目标

- 不改服务端协议，不在 UI 之外拦截；不拦截附件上传（上传只建会话、不发送，真正发送时仍会弹窗）。
- 不拦截侧问、漏洞自动对话等其它发送入口。
- 不自动替用户选择任务（漏洞拉回时按 finding 预选任务属于既有显式行为，保留）。

## 测试

新增 ChatPage 门禁用例（vitest + jsdom，mock fetch）：

- 草稿态未绑定点击发送 → 出现弹窗，且不创建会话、不发消息。
- 弹窗选任务并确认 → `POST /api/conversations` 请求体带 `task_id`，随后 `POST /api/conversations/{id}/messages`。
- 会话态未绑定 → 弹窗；确认后先 `PATCH /api/conversations/{id}/task`，再发送。
- 取消 → 无绑定/发送请求，输入框内容保留。
- 已绑定会话 → 不弹窗，直接发送。
- 无任务可选 → 确认按钮禁用。

回归：现有 `chatPagePrefill.test.tsx`、`chatUpgradeUi.test.tsx` 全部通过。
