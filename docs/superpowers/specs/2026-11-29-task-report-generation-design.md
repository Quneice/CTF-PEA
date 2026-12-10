# 任务完成自动生成渗透测试报告（.md）设计

日期：2026-11-29
状态：已实施（TDD 全绿；偏差见文末）
范围：桌面 fork（server/ + db/ + frontend/，共享层增量改动，上游同样受益）

## 意图

任务进入终态（done / failed / timeout）时，系统**自动**生成一份结构化的渗透测试
报告 Markdown 并存储；用户打开任务详情的「报告」页签即可查看并一键下载 .md。
用户已确认形态：**渗透测试报告**（执行摘要 / 漏洞发现 / 测试覆盖 / 证据附录），
不是 CTF WP 叙事体。

## 现状（调研结论）

- `GET /api/report?task=`（server/server.go getReport）已存在：现算现渲染
  `report.Markdown`（仅 findings + 全局资产计数），**无存储、无 attachment 下载头**；
  资产计数用的是全局 `QueryByType` 而非任务范围（顺带修正）。
- 前端 `ReportTab`（tabRegistry 13 tab 之一）已有渲染/复制/另存（apiDownload）/重试。
- 任务终态写入收口于 `Manager.SetTaskStatusGuardedReason`（server/manager.go:1971，
  CAS 首写者赢），三条完成路径（engine_goalmet.go:116 / engine.go:940 /
  engine_timeout.go:290）全部经过它；won=false 即已有终态，天然防重复触发。
- `report/` 包为纯 Markdown 渲染（无 IO），`report.FindingsMarkdown` /
  `SingleFindingMarkdown` / `FindingFilename` 可复用。
- 数据齐备：`db.Task`（CompletedAt/StopReason）、`db.TaskCoverage`（任务范围覆盖率）、
  `db.DBFinding`（Severity/Endpoint/Parameter/Evidence/**Report 已有 LLM 详细报告**）、
  `db.Intelligence`（凭据/线索/敏感数据，含 flag）、activity 时间线。
- LLM：`globalProvider()` + `llm.CompletionRequest`（side_questions.go 先例）。
- 下载先例：`setDownload`（Content-Disposition attachment + RFC 5987）。

## 目标

1. 任务终态后自动生成报告并**存储**；完成后打开「报告」页签即可下载 .md。
2. 报告结构：元信息 → 执行摘要 → 漏洞发现（按严重程度，含位置/证据/已有详细报告）
   → 测试覆盖（任务范围 × 已测）→ 情报附录（凭据/敏感数据/flag，若开关开启且有记录）
   → 时间线概要（时长、发现数、活动/工具调用计数）。
3. 执行摘要由 LLM 基于结构化事实生成；LLM 不可用/失败时回退为模板统计摘要
   （其余章节始终为确定性模板渲染，不依赖 LLM）。
4. 「重新生成」按钮手动触发重新生成（终态任务可用）；下载走 attachment 头 +
   RFC 5987 中文文件名。
5. 旧任务 / 未终态任务向后兼容：无存储报告时按现有方式现算渲染。

## 非目标

- CTF WP 叙事模板（用户已选渗透报告形态；模板预留扩展点不实现）。
- PDF / HTML 导出、zip 打包归档集成。
- sidecar 单工具 job 的报告（工具产物已有 artifact 下载）。
- 报告的自动推送（notify 已有 finding 事件，不在本次范围）。

## 方案取舍（已决）

| 决策点 | 选项 | 选择与理由 |
| --- | --- | --- |
| 触发方式 | a) 三个引擎路径各自调 b) scheduler 水位轮询 c) SetTaskStatusGuardedReason 内钩子 | **c**：单一收口点，覆盖全部终态路径，won 语义天然去重；异步 goroutine，不阻塞终态写入 |
| 存储 | a) 任务工作区文件 b) 新表 task_reports | **b**：可跟踪 generating/done/failed 状态供前端轮询；随 DB 备份；schema.sql 幂等迁移（重启即迁移） |
| 摘要生成 | a) 纯模板 b) 纯 LLM 整篇 c) 模板骨架 + LLM 仅写执行摘要 | **c**：结构化章节必须与数据一致（模板保证），摘要是唯一需要"人话"的部分；失败回退模板句 |
| GET 语义 | a) 只读存储 b) 存储优先 + 现算回退 | **b**：旧任务/运行中任务保持现有体验 |

## 设计

### 数据库（db/schema.sql + db/task_reports.go）

```sql
CREATE TABLE IF NOT EXISTS task_reports (
    task_id   BIGINT PRIMARY KEY REFERENCES tasks(id) ON DELETE CASCADE,
    status    TEXT NOT NULL DEFAULT 'generating',  -- generating|done|failed
    content   TEXT NOT NULL DEFAULT '',
    generator TEXT NOT NULL DEFAULT '',            -- llm|template（摘要来源）
    error     TEXT NOT NULL DEFAULT '',
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
```

`db` 层方法：`UpsertTaskReport` / `GetTaskReport(taskID)` / `SetTaskReportStatus`。

### 渲染（report/task_report.go，纯函数）

`TaskReportMarkdown(TaskReportInput) string`，输入为已装配的结构化事实
（任务元信息、findings、coverage、intelligence、时间线计数、摘要文本）；
severity 排序 critical→high→medium→low；每条发现含 Endpoint/Parameter、Summary、
Evidence 代码块、已有 `findings.report` 详细报告全文附后。文件名函数
`TaskReportFilename(task)`（复用 sanitize 逻辑思路，含任务名）。

### 服务端（server/task_report.go）

- `Manager.SetTaskStatusGuardedReason` 末尾：`if won && pgdb.IsTerminal(status) { go m.generateTaskReport(id) }`。
- `generateTaskReport`：装配事实 → 先 upsert status=generating → 组装模板全文，
  `globalProvider()` 可用则一次 `Complete()` 生成执行摘要并替换摘要段，失败/超时
  （60s ctx）回退模板摘要 → upsert done(generator=llm|template)；异常置 failed(error)。
  全程不 panic 外泄；任务删除级联清理。
- `GET /api/report?task=&download=1`：存储 done → 返回内容（download=1 时
  setDownload `渗透测试报告-<任务名>.md`）；status=generating → JSON
  `{status:"generating"}`；无记录/failed → 现算模板回退（download=1 同样加头）。
- `POST /api/tasks/{id}/report/generate`：终态任务重开 generating 并异步重新生成；
  非终态返回 409。路由注册进 server.go，requireAuth 自动覆盖。

### 前端（ReportTab + useTaskReportStore）

- store 扩展：识别 `{status:"generating"}` → 显示「报告生成中…」并 3s 轮询。
- 「重新生成」改为 POST generate（终态可用，运行中禁用并提示）；有内容时始终显示
  「下载 .md」与「复制」；下载改走 `download=1`。
- 完成时机提示：TaskDetailPage 已有 terminal 判断，报告 tab 徽标「已生成」。

### 测试（TDD）

- report/：TaskReportMarkdown 表驱动（severity 排序、空 findings、详细报告拼接、
  文件名 sanitize）；先红后绿。
- db/：task_reports CRUD + schema 幂等（建库两次跑 schema.sql）。
- server/：终态钩子触发一次且 won=false 不重复；LLM 失败回退模板（fake provider）；
  GET 三态（done/generating/回退）；POST 终态校验；download 头断言。
- frontend/：ReportTab 生成中轮询、重新生成 POST、下载带 download=1。

## 交付边界

完成后 `go test ./...`（server/db/report 相关包）+ frontend vitest 全量通过；
docs/pentest-tools.md 不涉及（平台功能非 sidecar），在 README 功能清单不动
（桌面 fork 无 README 变更义务）。

## 实施偏差记录（2026-11-29 实施完成）

- 生成器挂在 **Server** 而非 Manager（`globalProvider` 是 Server 方法）；Manager 只新增
  `OnTaskTerminal func(taskID int64, status string)` 回调字段，`SetTaskStatusGuardedReason`
  终态首写成功后 `go` 调用，`server.New` 里经 `wireTaskReportHooks` 接线。
- `GET /api/report`：数字 task 参数直读 DB 三态；**非数字（如 active）保留旧的
  ResolveTask 现算路径**。顺带修复旧实现两个问题：资产计数用的是全局查询而非任务
  范围；任务不在内存（重启后）时 404——新实现按任务直读 DB。
- 渲染器补充：coverage 存在但完全无数据（未锚定范围）时省略「测试覆盖」章节。
- 前端轮询节奏：首查 250ms（模板生成秒级完成），后续 1s。
- 手动重新生成：非终态返回 409；重复点击直接重启 generating（POST 语义为重新生成）。

### 已知无关问题

`go test ./server/` 全量在共享真实开发库的测试上存在**既有 flaky**（失败测试名轮换，
如 TestTimedOutTaskRevival… / TestNotifyDigest…；摘除本功能接线后仍复现，单独跑必绿）。
本功能新增测试均用隔离临时 SQLite 库，多次重复运行稳定。
