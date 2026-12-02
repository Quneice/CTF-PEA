# 侦察工作台与 AI 情报复用设计

日期：2026-12-02
状态：待批准

## 1. 意图与为什么

现状：

- 目录枚举、端口扫描、Web 指纹、子域名枚举（再加同类的 JS 接口提取、HTTP 响应头，共 6 个已接入侦察工具）埋在「渗透工具」可折叠分组 → 分类 → 卡片的深处，手动调用路径深。
- 每个工具详情页只保留「最近一次任务」的内存态展示（`usePentestToolsStore` 单 `job` 字段），没有按目标沉淀的历史；关页即丢上下文。
- 手动侦察与 AI 渗透完全隔离：AI 任务要么自己从头扫一遍（费时、对目标产生重复流量），要么完全没有情报可用。sidecar 的 `pentest_list_jobs`/`pentest_get_job` 虽然能查历史 job，但模型既不知道 job_id，也没有任何机制主动提示它去看。

目标形态：**侦察先行** —— 用户先在工作台手动跑侦察，结果按目标沉淀成情报库；之后发起 AI 渗透任务时，匹配目标的侦察摘要自动进入 AI 的系统提示词，AI 也能按需查询完整历史，并且支持从工作台一键发起带着情报的任务。

## 2. 已确认的决策（与用户对齐）

| # | 决策点 | 结论 |
| --- | --- | --- |
| 1 | 侧栏形态 | 「侦察工作台」聚合页 `/recon`（否决：折叠分组直达、4 平铺项） |
| 2 | AI 引用机制 | 自动注入 + 按需查询双通道 |
| 3 | 工具范围 | 6 个：`pentest.scan.dir-enum`、`pentest.scan.port-scan`、`pentest.scan.web-fingerprint`、`pentest.scan.subdomain-enum`、`pentest.scan.jsfinder`、`web.http_headers` |
| 4 | 渗透工具目录页 | 保留 6 张已接入卡片，加「在工作台打开」跳转（否决：从目录页隐藏） |
| 5 | 一键发起 | 工作台目标视图提供「发起 AI 渗透任务」按钮，侦察摘要随任务 goal 带入 |

## 3. 目标

- **G1 工作台页**：`/recon` 路由。左侧目标列表（按 target 归组、显示各工具命中计数、可搜索），中间 6 个工具标签页（复用现有面板执行），右侧/下方当前目标的情报汇总视图（指纹/端口/子域/目录/JS 接口/响应头合并展示，可展开明细、可删记录）。
- **G2 结果落库**：主程序后台同步器把 sidecar 已完成的侦察 job 增量同步进主库新表 `recon_records`。手动跑和 AI 跑的都进同一份历史。
- **G3 自动注入**：AI 任务（planner / worker / mainagent）启动时，代码层追加按任务 scope 匹配的侦察摘要块。
- **G4 按需查询**：新增原生 agent 工具 `get_recon_results(target?, tool_id?, limit?)`，AI 可查完整历史。
- **G5 一键发起**：目标视图上「发起 AI 渗透任务」→ 创建任务，goal 携带该目标侦察摘要，并注册 task_scope。
- **G6 目录页跳转**：渗透工具目录页 6 张卡片加「在工作台打开」。

## 4. 非目标

- 不把侦察结果写回 `assets` 资产表（工作台已按目标归组满足本需求；资产页写回留作后续独立决策）。
- 不改 sidecar（`internal/pentesttools`）任何代码，归一化与存储全部在主程序。
- 不做指纹→Nday 自动联动、WebSocket 双向终端、结果人工批注/编辑。
- 不改现有工具详情页 `/pentest-tools/:toolId` 的行为。

## 5. 反目标（红线）

- 注入内容与查询工具返回值不得包含 `token-admin`、SSH 凭据等敏感信息；只含侦察事实（端口、路径、CMS、子域等）。
- 注入块只陈述事实，不替 AI 下漏洞结论。
- 同步器/工作台任何故障不得影响任务创建与运行（sidecar 不可达时静默退避）。

## 6. 约束

- **提示词模板兼容**：agent 提示词是 DB 播种的 Go 模板，`missingkey=error`（`agent/prompt.go:79-89`），老库不会重新播种新占位符 → 情报块必须走**代码追加**路径，不改模板文案。
- **prompt cache**：情报块必须 session-fixed（任务开始时生成一次，轮次间不变），放进 `deferredSystem` 的缓存边界内（`agent/deferred.go:36`）。
- **scope 匹配语义**：复用 `agent/scope.go` / `db/task_scope_checker.go` 的域名后缀边界匹配与 IP/CIDR 包含判断，不另造一套。
- **体积控制**：sidecar `GET /api/jobs` 列表返回全量 stdout 与 Data（`internal/pentesttools/service/httpapi.go:212-225`）；同步器只落 `data` 摘要 + stdout 尾部截断，单记录设大小上限（目录枚举大字典可能数千命中行，summary 行数 cap）。
- **工作台依赖**：sidecar 未启动时复用现有 503 + 「工具服务不可用」文案模式；情报汇总视图读主库，不受 sidecar 状态影响。

## 7. 方案与取舍

### 7.1 结果如何进主库（关键分叉）

| 方案 | 说明 | 取舍 |
| --- | --- | --- |
| (a) 前端完成后上报 | 工作台/job 完成时 POST 主程序 | 只覆盖工作台里跑的；AI 跑的、详情页跑的漏掉 |
| (b) **服务端轮询同步（选定）** | server 内 goroutine 周期拉 sidecar `GET /api/jobs?limit=…`，按 `job_id` 去重增量入库 | 手动 + AI 全覆盖；实现集中在主程序；sidecar 零改动；首次运行天然回填历史 |
| (c) sidecar 回调/webhook | sidecar 主动推 | 主程序对 sidecar 是单向代理，反向通道不存在，需改 sidecar，违背约束 |

选定 (b)：周期 ~15s，失败退避；只同步 6 个白名单工具、`status=success` 的 job。

### 7.2 AI 自动注入的挂载点

| 方案 | 说明 | 取舍 |
| --- | --- | --- |
| (a) 填充已声明未用的 `{{.AssetSummary}}` | 变量目录里已存在（`db/db.go:268-276`），但老库提示词模板没有该占位符，渲染不生效，且需逐 agent 改模板 | 否 |
| (b) **`deferredSystem` 追加代码段（选定）** | 与 `pentestToolsPolicy` 同层追加 `<recon-context>` 段（`agent/deferred.go:19-38`） | 一处挂载覆盖 planner/worker/mainagent/chat 四个调用点；代码所有、改不掉；在缓存边界内 |

实现要点：`deferredSystem` 现在只收 `DeferredInfo`，需要把任务上下文（scope 条目）传进来——倾向新增包级回调（仿 `PromptOverride`/`OpsecEnabled` 的 server 装配模式），调用点传入 scope。无 scope 的任务取最近记录（默认 7 天内、最多 20 条）。

`pentestToolsPolicy` 文案补一条：「上下文中已有侦察情报（recon-context）时优先复用，不要重复扫描；完整历史用 `get_recon_results` 查询」。

### 7.3 按需查询的实现位置

| 方案 | 说明 | 取舍 |
| --- | --- | --- |
| (a) sidecar MCP 加工具 | sidecar 读不了主库 SQLite，需要反向数据通道 | 否 |
| (b) **agent 原生工具（选定）** | 仿 `insert_assets`（`agent/tools_insert.go:121+`）注册 `get_recon_results`，直接查主库 | 与现有域工具模式一致 |

### 7.4 工作台布局与面板复用

```
┌─侧栏─┬────────────────────────────────────────────┐
│ 侦察  │ [目标搜索框]                    [发起AI渗透任务] │
│      ├──────────┬─────────────────┬───────────────┤
│      │ 目标列表   │ 工具 tabs(6)     │ 目标情报汇总     │
│      │ example.com│ 目录|端口|指纹|   │ 指纹: WP 6.4   │
│      │ 1.2.3.4    │ 子域|JS|响应头    │ 端口: 80/443.. │
│      │ (每行命中数)│ ┌─────────────┐ │ 目录: /admin.. │
│      │            │ │ 现有面板/控制台│ │ 子域: api..    │
│      │            │ └─────────────┘ │ (展开明细/删除) │
└──────┴──────────┴─────────────────┴───────────────┘
```

面板复用：`PentestToolDetailPage.tsx:78-181` 的 toolId→panel 映射抽成共享 registry（如 `components/pentest/panelRegistry.tsx`），工作台与详情页共用。执行链路复用 `usePentestToolsStore` + `usePentestJobEvents`（SSE done 后刷新情报视图）。

### 7.5 一键发起

- `POST /api/tasks`（`server/server.go:881`）创建任务；goal 用模板：「对 <target> 进行渗透测试。已有侦察情报：<recon 摘要>」。
- scope 注册：核实 `createTask` 是否直接支持 scope 字段；不支持则创建后走现有 scope/资产登记 API。
- 完成后前端跳 `/tasks/{id}`。

## 8. 数据模型

`db/schema.sql` 追加：

```sql
CREATE TABLE IF NOT EXISTS recon_records (
    id             INTEGER PRIMARY KEY,
    job_id         TEXT NOT NULL UNIQUE,        -- sidecar job id，去重键
    tool_id        TEXT NOT NULL,               -- 6 工具白名单
    target         TEXT NOT NULL,               -- 归一化目标(URL/host/CIDR/根域)
    root_domain    TEXT,                        -- 可解析时填充，便于域匹配
    params_json    TEXT NOT NULL DEFAULT '{}',
    summary_json   TEXT NOT NULL DEFAULT '{}',  -- 归一化摘要（行数 capped）
    stdout_tail    TEXT NOT NULL DEFAULT '',    -- 截断的 stdout 尾部
    job_created_at TIMESTAMP,
    ingested_at    TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_recon_target ON recon_records(target);
CREATE INDEX IF NOT EXISTS idx_recon_tool_time ON recon_records(tool_id, job_created_at);
```

target 归一规则（builder 以 Go 实现的参数名核实为准）：

| 工具 | target 来源 | summary 要点 |
| --- | --- | --- |
| `pentest.scan.dir-enum` | `params.target_url` → origin(+去尾斜杠) | `rows[{path,status,note?}]` cap 500、`wildcard` |
| `pentest.scan.port-scan` | `params.target`（可能是 CIDR/段，原样保留） | `data.ports[{target,port}]` cap 500 |
| `pentest.scan.web-fingerprint` | `params.target_url`/`url` | CMS 命中 `[{name,confidence,source}]` cap 100 |
| `pentest.scan.subdomain-enum` | `params.domain`（根域） | 子域 `[{subdomain,ip,alive,title?}]` cap 500 |
| `pentest.scan.jsfinder` | `params.page_url`/`url_text` 首行 | 提取 URL 列表 cap 500 |
| `web.http_headers` | `params.url` | `status` + 关键头（server/x-powered-by 等） |

## 9. 注入块格式（示意）

```text
<recon-context>
以下是侦察工作台沉淀的目标情报（手动/AI 扫描结果，已按本任务授权范围匹配）。优先复用这些结论，不要重复扫描；完整历史用 get_recon_results 查询。
# example.com（2026-12-01 14:20）
- 指纹：WordPress 6.4（置信度 0.9）
- 端口：80/http、443/https、3306/mysql
- 子域：api.example.com(1.2.3.4, 存活)、mail.example.com(CNAME)
- 目录：/admin(200)、/backup.zip(200)、/phpinfo.php(200)
- JS 接口：/api/v1/login、/api/v1/user
# 192.168.1.0/24（2026-11-30）
- 端口：192.168.1.10:22,80,3389；192.168.1.20:6379
</recon-context>
```

上限 ~4KB；超出按工具组裁剪并标注「已截断，可用 get_recon_results 查询完整结果」。

## 10. 改动清单

前端：

- `router/index.tsx` 加 `/recon`；`lib/pageTabs.ts` `STATIC_TITLES['/recon']='侦察工作台'`；`AppLayout.tsx` 功能组加平铺项「侦察」（Radar 图标）。
- 新页 `pages/ReconWorkbenchPage.tsx` + store `useReconStore`（走主库 REST）。
- `components/pentest/panelRegistry.tsx`：从 `PentestToolDetailPage` 抽出 toolId→panel 映射。
- `PentestToolsPage.tsx`：6 张卡加「在工作台打开」。

后端：

- `db/schema.sql` + `db/recon.go`（recon_records store：Upsert/Query/Targets/Delete）。
- `server/recon_sync.go`：同步器（装配进 `server/assembly.go`，复用 sidecar 内部调用与 admin token 注入路径）。
- `server/recon_api.go`：`GET /api/recon/records?target=&tool_id=&limit=`、`GET /api/recon/targets`、`DELETE /api/recon/records/{id}`（注册进 `server/server.go`）。
- `agent/recon_context.go`：摘要块构建 + scope 匹配 + 截断；`agent/deferred.go` 接入；`agent/deferred.go` `pentestToolsPolicy` 补一句。
- `agent/tools_recon.go`：`get_recon_results` 注册（对齐 `insert_assets` 模式）。

## 11. 测试

- Go 表驱动：6 工具归一化（样本 `data_json`）、同步去重/退避、scope 匹配（后缀边界/CIDR 包含/无 scope 回退/截断）、`get_recon_results` 参数校验。
- 前端：工作台渲染、tab 切换、目标选择过滤、一键发起 payload；store 测试。

## 12. 留给实现者的决定

- 各工具 `params` / `data` 字段名以 `internal/pentesttools` Go 实现为准逐一核实（上文表格是前端面板视角的初稿）。
- `createTask` 对 scope 的支持程度与一键发起的最小 payload。
- panel registry 的具体形态（map vs switch 组件）。
- 注入块裁剪的优先级顺序（建议：按 target 时间新→旧，组内按 指纹→端口→子域→目录→JS→响应头）。
- 同步器生命周期与 sidecar 启停事件的挂钩方式。
