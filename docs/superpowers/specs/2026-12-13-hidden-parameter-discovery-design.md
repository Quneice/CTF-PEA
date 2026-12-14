# 隐藏参数发现（param-discover）设计

- 日期：2026-12-13
- 状态：待确认
- 涉及：`internal/pentesttools/`（tool + dicts + service）、`server/recon_*`、`frontend/src/components/pentest/`、`frontend/src/lib/dictionaryTypes.ts`

## 背景与意图

信息收集阶段需要探测接口的隐藏参数：以一个真实请求为基线，用参数字典逐个注入参数名，
根据响应变化判断该参数是否被后端接受/使用。用户明确要求支持 GET、POST、JSON、XML
多种请求方式，并希望使用可管理的参数字典。

现有 sidecar 工具架构（`core.Tool` + 注册即出现在工具页）与字典存储（`internal/pentesttools/dicts`）
可直接复用；字典目前只服务目录枚举，需要扩展出「参数字典」类型。

## 目标 / 非目标

目标：

1. 新增 `pentest.scan.param-discover` 工具，支持粘贴原始 HTTP 请求，按 Content-Type/手动选择
   注入 query、form、JSON、XML。
2. 多信号判定：反射、状态码、长度/内容差异、错误关键字、耗时；基线采样两次，输出置信度。
3. 参数字典持久化：字典增加 `kind=path|param`，内置参数名表 + 用户自定义参数字典，
   与目录字典隔离；字典管理器支持切换类型。
4. 接入「信息收集」侦察工作台：工具白名单、结果摘要、上下文摘要、前端 tab/面板。
5. 结果进入 recon 记录并展示在面板表格；不自动写资产库。
6. **AI 可调用**：工具注册后自动以 `pentest_param_discover` 暴露到 sidecar MCP；
   更新 MCP instructions 与 Agent 提示词，让 AI 会在参数发现场景主动调用，
   并走 `wait_seconds`/job 轮询与目标 allowlist 校验。

非目标：

- 不做参数值爆破（只发现参数名；值固定随机 canary）。
- 不自动把接口+参数写入资产/端点模型（后续可扩展）。
- 不支持 multipart/form-data、HTTP/2 原始报文、WebSocket。
- 不做 WAF 绕过/随机化规避；不做未授权外部扫描（与现有工具一致，只对用户给定目标请求）。

## 方案取舍

- **请求输入**：结构化字段 vs 原始 HTTP 请求 → **原始请求（用户已确认）**。一次粘贴即带全
  方法/路径/头/Body，最贴近 Burp/Repeater；另给 `target_url` 覆盖 scheme/host。
- **参数字典**：临时粘贴 vs 持久化 → **持久化（用户已确认）**。复用现有字典存储与管理器，
  增加 `kind`，工具按 `dict_id` 加载；仍保留临时 wordlist 覆盖。
- **判定**：仅响应差异 / 仅高置信 / 多信号 → **多信号综合（用户已确认）**，分级输出。

## 详细设计

### 1. 工具定义

`internal/pentesttools/tools/pentest/param_discover.go`：

- `NameAttr: "param-discover"`、`CategoryAttr: "pentest.scan"`、`VersionAttr: "1.0.0"`、超时 600s。
- 参数：

| 参数 | 类型 | 默认 | 说明 |
|---|---|---|---|
| `raw_request` | text | 必填 | 原始 HTTP 请求；第一行方法/路径，空行后 Body |
| `target_url` | string | 必填 | `http(s)://host[:port]`；面板会从请求首行/Host 头自动预填，可覆盖；MCP allowlist 依赖此参数 |
| `injection` | select | `auto` | auto/query/form/json/xml |
| `dict_id` | string | `params-builtin` | 参数字典 ID |
| `wordlist` | text | 空 | 一行一个参数名；填写后覆盖 dict_id |
| `threads` | int | 10 | 并发，1–50 |
| `timeout` | int | 10 | 单请求超时（秒） |
| `follow_redirects` | bool | false | 默认不跟随，3xx 作为判定信号 |
| `min_length_delta` | int | 32 | 长度差阈值（字节） |
| `time_delta_ms` | int | 1500 | 耗时差阈值（毫秒） |

- `resolveWords`：优先 `wordlist`；否则 `dicts.Store.Get(dict_id)`，要求 `kind=param`；
  内置参数名表按常见 API/分页/认证/文件/调试/跳转分类，约 200–300 词。
- 参数名清洗：去空白、去重、跳过含空格/控制字符的项；XML 仅接受
  `^[A-Za-z_][A-Za-z0-9_.-]*$`，不合法项跳过并在 notes 计数。

### 2. 请求解析与注入

解析 `raw_request`：

- 首行 `METHOD SP request-target SP HTTP/x.y`；request-target 支持 origin-form 与 absolute-form。
- Header 行 `k: v`，空行后为 Body；剥离 `Content-Length`/`Transfer-Encoding`（重新计算），
  Host 头用于确定目标；`target_url` 提供 scheme+host 时覆盖 Host。
- 目标 URL = `scheme://host[:port]` + request-target；`follow_redirects=false` 时不跟随。
- TLS 校验与代理沿用 sidecar 现有 HTTP client 约定（录制代理开启时走代理）。
- 请求头默认补 `User-Agent`；保留 Cookie/Authorization 等认证头。

注入位置：

- `query`：在 URL query 末尾追加 `name=canary`（URL 编码）；GET/HEAD/DELETE 默认。
- `form`：Body 末尾追加 `name=canary`；`application/x-www-form-urlencoded` 默认。
- `json`：解析顶层 JSON 对象；已存在同名 key → 跳过该候选（记 note）；数组/标量根 → 报错。
- `xml`：用 `encoding/xml` 校验并定位根元素结束位置，在根结束标签前插入
  `<name>canary</name>`；空 Body → `<root><name>canary</name></root>`。
- `auto`：有 Body 且 Content-Type 含 `json`→json、含 `xml`→xml、
  含 `x-www-form-urlencoded`→form；否则 query。

canary：`ctfp` + 随机 6 字节 hex；同一轮所有参数使用不同 canary（便于反射定位）。

### 3. 多信号判定

基线：同一请求发送 2 次，记录 status、body 长度、body 归一化哈希、耗时。

- 基线不稳定（两次 status/长度差超阈值或 body 哈希不同）：以两次长度差的最大值为动态阈值，
  并在结果 notes 标注「基线不稳定，低置信结果需人工复核」。
- 每个参数请求后计算信号：
  1. **反射**：响应体或响应头出现 canary → `high`。
  2. **状态码变化**：与基线 status 不同 → `high`（3xx/4xx/5xx 变化均计）。
  3. **长度变化**：`abs(len-baseline_len) > min_length_delta` → `medium`。
  4. **内容变化**：归一化哈希不同且长度差超过动态阈值 → `medium`。
  5. **新错误关键字**：响应中新出现且基线没有的关键字（`invalid parameter`、
     `unexpected parameter`、`unknown field`、`missing parameter`、`required`、
     `SQL syntax`、`ORA-`、`ODBC`、`stack trace`、`Exception` 等）→ `high`。
  6. **耗时变化**：`elapsed - baseline_elapsed > time_delta_ms` → `low`。
- 置信度取最高命中信号；无任何信号不输出（计入 tested）。响应体读取上限 1MB，
  stdout/stderr 沿用 job 上限。
- 结果行：`param / placement / confidence / status / length_delta / reflected /
  new_errors / elapsed_ms / evidence`；`evidence` 截断 200 字符。
- 并发 worker pool，参数级取消；进度按已测/总数上报。
- Summary（供 recon 记录与 MCP 返回值）：`{rows, baseline:{status,length,elapsed_ms,stable},
  placement, tested, total, notes}`；行数上限 500。

### 4. 参数字典（持久化）

- `dicts.Dictionary` 增加 `Kind string json:"kind,omitempty"`，取值 `path`（缺省）|`param`；
  `Summary` 同步返回 `kind`。
- `normalizeDictionary`：kind 为空 → `path`；非 path/param → 报错。
- `Store.List(kind string)`：空 = 全部；`GET /api/dicts?kind=param` 过滤。
- 新增内置 `data/params-builtin.json`：`id=params-builtin`、`kind=param`、约 200–300 个常见参数名
  （`id/uid/user/username/account/email/page/limit/offset/sort/order/q/keyword/search/
  callback/redirect/url/next/from/debug/test/admin/token/key/api_key/access_token/
  cmd/exec/file/path/template/format/lang/type/action/...`），中文备注/标签可选。
- 用户可在字典管理器新建参数字典（ID 前缀 `params-`），与目录字典隔离显示。
- 前端 `dictionaryTypes.ts`：`Dictionary/Summary` 增加 `kind`；`listDictionaries(kind?)`。
- 调用方调整：`DirEnumPanel` 与 `FuzzPositionsPanel` 只列 `path`；新工具只列 `param`。
- 字典管理器：顶部「目录字典 / 参数字典」切换；列标题按类型显示「路径/参数」；
  新建时按当前类型生成 ID 前缀（`dict`/`params`）；其余增删改保存逻辑复用。

### 5. 侦察工作台接入

- `server/recon_normalize.go`：`reconToolIDs` 增加 `pentest.scan.param-discover`；
  新增 case 解析 `target_url`（为空则从 `raw_request` 首行 + Host 解析），
  summary 保留 `rows`（param/confidence/status/evidence）、`tested/total/placement/baseline`。
- `server/recon_context.go`：新增一行摘要「隐藏参数：debug(high)、id(medium)…」。
- `server/recon_ingest.go`：不新增资产写入（非目标）。
- `frontend/src/lib/reconTypes.ts`：`RECON_TOOLS` 增加 `隐藏参数` tab。
- `panelRegistry.tsx` 注册新面板；侦察工作台与工具页共用。

### 5.1 AI / MCP 调用

- 注册后 sidecar 自动暴露 MCP 工具 `pentest_param_discover`（`mcpToolName` 规则，schema 由
  ParamSpec 自动生成），无需单独写 MCP handler；`wait_seconds`、job 轮询、审计、取消等复用现有机制。
- `mcpInstructions` 增加：发现接口隐藏参数时用 `pentest_param_discover`，必须提供
  `raw_request` 与 `target_url`，先用内置 `params-builtin` 快速探测，再按需指定参数字典/wordlist；
  结果按 confidence 复核，反射/错误关键字命中的参数优先验证。
- `agent/promptcatalog.go` 的侦察与 Web 测试提示补充该工具（与目录枚举、JSFinder 同段），
  要求 AI 在识别到接口参数面时主动调用，不要用 Bash/curl 拼接参数。
- `target_url` 必填，保证 `checkAllowedTargets` 的 allowlist 生效；MCP 返回 summary rows，
  Agent 可据此继续验证（如对高置信参数做取值测试）。
- 更新 `internal/pentesttools/service/mcp_test.go` 的 tools/list 断言与 `agent/deferred_test.go`
  的提示词断言；`docs/pentest-tools.md` 工具表/MCP 示例/Agent 映射同步。

### 6. 前端面板

`frontend/src/components/pentest/panels/ParamDiscoverPanel.tsx`：

- 原始请求 textarea（等宽、最小 10 行，placeholder 给出 GET/POST 示例）；粘贴时自动从首行
  与 Host 头解析并预填目标 URL（用户可改）。
- 目标 URL（必填，自动预填）、参数字典下拉（param 类型）、临时参数 textarea。
- 注入方式 select（自动/查询串/表单/JSON/XML）、线程、超时、跟随重定向、
  长度阈值、耗时阈值。
- 运行/取消 + JobConsole；结果表列：参数/位置/置信/状态/长度差/证据；
  notes 展示基线状态与稳定性提示。
- 复用 `PentestResultTable`、`ResizableTable` 的列宽能力（结果表用 PentestResultTable，
  字典管理器沿用现有表格）。

## 测试

- Go 单测（`param_discover_test.go`，httptest）：
  - 原始请求解析：方法/路径/头/Body、Host 与 target_url 优先级、非法请求错误；
  - 注入：query/form/json/xml 的构造与转义；JSON 已存在 key 跳过；非法 JSON/XML 报错；
  - 判定：反射/状态变化/长度变化/错误关键字/耗时各自触发与置信度；基线不稳定时阈值放宽；
  - 字典：param 字典加载、wordlist 覆盖、非 param 字典拒绝；XML 非法参数名跳过；
  - 重定向默认不跟随。
- 字典层：kind 缺省/非法/过滤、内置 param 字典存在、API `?kind=param`。
- 服务注册：`/api/tools` 列表包含新工具（更新 mcp 列表断言）。
- MCP：`tools/list` 含 `pentest_param_discover` 且 schema 必填 `raw_request`/`target_url`；
  `tools/call` 缺少 `target_url` 时被 schema/allowlist 拒绝；instructions 提及该工具。
- Agent：`agent/promptcatalog.go` 提示词断言包含 `pentest_param_discover`。
- 前端：面板渲染/运行参数/目标自动预填；字典管理器类型切换与列表过滤；DirEnum/Fuzz 只列 path。
- 侦察：normalize/context 对新 summary 的提取；`RECON_TOOLS` 新 tab。
- 全量：`go test ./internal/pentesttools/... ./server`；前端 vitest/tsc/build；wails build。

## 风险

- 动态页面（CSRF token/时间戳）会造成误报：基线两次 + 动态阈值 + 置信度分级缓解。
- JSON/XML 结构复杂时注入可能不适用：明确报错或跳过并计入 notes，不做静默猜测。
- 参数字典 kind 扩展需同步所有字典调用方，避免目录枚举/模糊测试选中参数名。
- 大响应/大量参数占用内存与时间：1MB 响应上限、并发上限、结果行上限。
- 工具只做单接口探测，不做全站爬取（后续可接 JSFinder 结果）。
