# 敏感信息中心（用户资产情报）设计

**日期**：2026-12-13
**状态**：已确认，开始实施

## 目标

在授权渗透/CTF 场景中，自动收集并集中展示从 JS、HTTP 流量、工具输出中发现的用户资产与敏感信息：
API Key、OSS/云凭据、数据库连接串、手机号、邮箱、身份证、银行卡、SQL 注入用户数据、人员/公司信息。
结果用于指导下一步利用（凭据复用、社工、横向、数据取证），并与任务、资产关联。

## 非目标

- 不做跨用户/云端同步；数据仅存本地 SQLite。
- 不做二次脱敏；沿用凭据库的明文 + 一键复制惯例（本地工作台）。
- 首版不自动解析 SQL dump 的表结构；由 AI 以 `user_record` 聚合记录，正则只负责抓取 dump 中的 PII。

## 方案选择

| 方案 | 取舍 |
|------|------|
| 新建独立表 + 新页面 | 隔离干净，但与已有 `asset_intel_items` 重复，双份存储/去重逻辑 |
| **复用 `asset_intel_items` + 新增情报页（选定）** | 已有去重、来源、置信度、关联资产字段；只需补类型、查询/更新 API 与页面 |
| 只扩展任务情报 tab | 改动小，但跨任务/跨资产无法聚合，且自动扫描项没有归属任务 |

## 架构

### 1. 分类（intel_type）

固定枚举（`internal/intel` 与 `db` 共用）：

- `api_key`：通用 API Key / Token / JWT / Secret
- `cloud_key`：云与 OSS 凭据（AKIA/ASIA、LTAI、AKID、AccessKeySecret）
- `db_uri`：数据库连接串（mysql/postgres/mongo/redis/jdbc 等）
- `account`：账号、用户名、用户资料片段
- `phone` / `email` / `id_card` / `bank_card`
- `user_record`：SQL 注入等拿到的用户数据（表名/列/条数/少量样例，JSON 存 value）
- `person` / `company`：姓名、公司/组织；公司名支持中文「XX有限公司」正则，姓名主要靠 AI
- `sensitive_data`：旧版任务情报镜像的通用敏感数据（兼容）
- `credential` / `lead`：旧版凭据/线索镜像（兼容，页面可筛）
- `other`

别名归一：`phone_number`→`phone`、`company_info`→`company`、`apiKey`→`api_key` 等。

### 2. 采集

**A. 流量自动扫描（服务端）**
- 后台 goroutine（10s）增量读取 `traffic` 库 `exchanges`（按 rowid 游标，检测表清空后回退）。
- 只扫响应体：按 `resp_len` 限制（≤1MB），文本/JSON/JS/HTML 才扫；跳过二进制。
- 命中写 `asset_intel_items`：`source=traffic_scan`、`source_url=url`、`status=suspected`、
  `confidence=0.9`；按源 host 反查资产得到 `company_id`/`related_asset_id`，查不到则全局（0/0）。
- 开关设置 `intel_scan_enabled`（默认开）；游标 `intel_scan_cursor`。
- 提供「回扫历史」：把游标重置为 0。

**B. 工具产物（服务端）**
- 现有 `recon_sync` 每 15s 拉取全部 job。成功 job：
  1. `data.sensitive_findings`（jsfinder 内联扫描结果）直接入库；
  2. 否则用提取器扫 `stdout`（覆盖 sqlmap dump、其他工具输出）。
- 用新表 `intel_ingested_jobs(job_id PRIMARY KEY)` 保证每个 job 只处理一次，避免重复更新覆盖用户状态。
- `source_url` 取 finding 自带 URL，否则 job params 的 `target_url/url/target`。

**C. jsfinder 内联扫描（sidecar）**
- `jsfinderFetch` 读到响应后，用共享提取器扫描 HTML/JS 原文；通过 context 注入的线程安全收集器聚合。
- 结果放入 job `data.sensitive_findings`（每项 `type/value/context/source_url`）。

**D. AI 记录**
- 已有 `record_asset_intel` / `list_asset_intel` 内置工具；把 `intel_type` 从自由文本改为枚举，
  描述中补充 `user_record` 的 JSON 形状与「公司/姓名靠人工判断」。
- 把两个工具加入 recon / vuln_test / exploit 阶段默认绑定（新库由 `builtinToolsByAgent` 播种，
  老库新增一次性迁移 `phase_agents_intel_tools_v1`）。
- `record_intelligence` 的敏感数据继续镜像进 `asset_intel_items`，`IntelType` 可选。

### 3. 提取规则（`internal/intel`）

保守、可解释、带校验：

- 云 AK：`AKIA/ASIA + 16`、`LTAI...`、`AKID...`
- 赋值式密钥：`api_key/secret_key/access_token/... = 16~128 位`
- JWT：三段 base64url
- DB URI：`scheme://...`
- 手机号：`1[3-9]\d{9}`（数字边界）
- 邮箱：含 TLD 过滤（排除 png/js/css 等伪邮箱）
- 身份证：18 位 + mod-11 校验
- 银行卡：Luhn 校验
- 公司名：中文后缀（有限公司/股份有限公司/集团/有限责任公司）
- 占位符过滤（example/your_/xxx/changeme/test/demo/null/undefined/{{}}/${}），
  每份响应最多 100 条、每值 ≤256 字符，context 取命中前后约 60 字符。

### 4. API

- `GET /api/intel-items?company_id&task_id&asset_id&intel_type&status&q&limit&offset`
  → `{items, total, counts:{type:n}}`
- `PATCH /api/intel-items/{id}` `{status}` → 更新确认/忽略
- `GET /api/intel-scan/state` → `{enabled, cursor}`
- `PUT /api/intel-scan/state` `{enabled}` → 开关
- `POST /api/intel-scan/rescan` → 游标归零，异步回扫

### 5. 展示

- 顶部导航新增「情报」页 `/intel`：
  统计卡（类型计数，点击筛选）、搜索、类型/状态筛选、表格（类型、值、标题、关联资产、来源、置信度、状态、时间）、
  详情抽屉（完整值 + 复制、context、来源 URL、关联资产/任务）、状态操作、CSV 导出。
- 自动扫描开关与「回扫历史流量」按钮放在页头。
- 任务详情与资产详情后续复用同一 store/组件（首版页面支持 `?task_id=`/`?asset_id=` 直达筛选）。

## 数据与并发约定

- 去重键：`(task_id|0, intel_type, normalized_value)`；值归一（邮箱小写、手机号/卡号去分隔符）。
- 自动项 `status=suspected`；用户确认后 `confirmed`；忽略 `dismissed`。自动重扫不得覆盖人工状态（job 只处理一次）。
- 扫描器单协程 + 互斥，失败只记日志，不影响任务。
- 提取器无网络、纯函数，便于单测。

## 测试

- `internal/intel`：每类规则的命中/误报/校验（Luhn、身份证校验位）。
- jsfinder：含密钥的 JS/HTML → `data.sensitive_findings`。
- db：类型归一、过滤/计数、状态更新、全局记录、job 幂等。
- server：job 提取入库幂等；流量响应体切分与扫描；API 校验。
- agent：工具 schema 枚举、阶段绑定迁移。
- 前端：store 映射/筛选、页面渲染（Vitest）。
