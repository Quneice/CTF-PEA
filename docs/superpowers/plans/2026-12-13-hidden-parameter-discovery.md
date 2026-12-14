# 隐藏参数发现（param-discover）Implementation Plan

**Goal:** 新增一个可被 GUI、侦察工作台与 AI（MCP）调用的隐藏参数发现工具：粘贴原始 HTTP 请求，用参数字典注入 query/form/JSON/XML，按多信号置信度输出命中参数。

**Architecture:** sidecar 新增 `pentest.scan.param-discover` 工具（自动注册即 MCP 暴露为 `pentest_param_discover`）；参数字典复用 `internal/pentesttools/dicts`，通过新增 `kind=path|param` 隔离目录字典与参数字典；主程序把结果归一化为 recon 记录；前端新增专用面板并接入侦察工作台 tab。

**Tech Stack:** Go（net/http、encoding/xml、encoding/json）+ React 18 + TypeScript + Vitest；sidecar 自动 MCP schema。

**Spec:** `docs/superpowers/specs/2026-12-13-hidden-parameter-discovery-design.md`

## Global Constraints

- 不执行 `git add` / `git commit`（用户未要求；工作树有多会话并行改动）。
- 新文件按 gofmt 风格；不整文件 `gofmt -w` 历史文件（避免 diff 噪音）。
- 参数字典必须 `kind=param`；目录枚举与 Fuzzer 只能看到 `kind=path`。
- 工具 `target_url` 必填（MCP allowlist 依赖）；面板从原始请求自动预填。
- 响应体读取上限 1MB；recon summary 行数上限 500；并发 1–50；单请求超时默认 10s。
- 不跟随重定向（默认 3xx 作为信号）；不写资产库；不爆破参数值。
- MCP 名称由 `mcpToolName` 自动生成：`pentest_param_discover`。

## Review Focus

- 原始请求解析边界（CRLF/LF、absolute-form、重复 Host、无 Body、Header 折叠）→ Task 2 覆盖。
- 注入转义与结构错误（JSON 已存在键/数组根、XML 非法名/非法结构、URL 编码）→ Task 2 覆盖。
- 基线不稳定时的误报与阈值放宽 → Task 3 用动态响应测试。
- 3xx 默认不跟随、超时/连接错误行处理 → Task 3 覆盖。
- 字典 kind 隔离（目录枚举/Fuzzer 不出现参数字典）→ Task 6 覆盖。
- 面板从原始请求自动预填 target → Task 7 覆盖。
- MCP schema 必填项、tools/list 与 Agent 提示词 → Task 4 覆盖。
- recon summary 提取与上下文渲染 → Task 5 覆盖。

---

### Task 1: 字典 kind 与内置参数字典

**Files:**
- Modify: `internal/pentesttools/dicts/dicts.go`
- Create: `internal/pentesttools/dicts/data/params-builtin.json`
- Modify: `internal/pentesttools/service/dicts_api.go`
- Test: `internal/pentesttools/dicts/dicts_test.go`、`internal/pentesttools/service/dicts_api_test.go`

**Interfaces:**
- Produces:
  ```go
  const (
      DictKindPath  = "path"
      DictKindParam = "param"
  )
  func ValidDictKind(kind string) bool
  type Dictionary struct { /* 既有 */; Kind string `json:"kind,omitempty"` }
  type Summary struct { /* 既有 */; Kind string `json:"kind"` }
  func (s *Store) ListByKind(kind string) []Summary
  ```
- `normalizeDictionary`：kind 为空 → `path`；非法 → `ErrInvalidDoc`。
- `ListByKind("")` 等价于 `List()`；否则只返回该 kind。
- `GET /api/dicts?kind=param` 过滤；非法 kind → 400。
- `params-builtin.json`：`id=params-builtin`、`kind=param`、名称「内置参数小字典」、≥150 个常见参数名（id/uid/user/page/limit/sort/q/callback/redirect/debug/admin/token/key/cmd/file/...）。

- [ ] **Step 1: 写失败测试**：
  - `dicts_test.go`：`TestDictionaryKinds`：保存 kind 为空的字典后 `Get` 得到 `Kind==path`；保存 `kind=bogus` 返回 `ErrInvalidDoc`；`ListByKind(DictKindParam)` 只含 `params-builtin` 且不含 `builtin`；`params-builtin` 的 entries ≥150。
  - `dicts_api_test.go`：`GET /api/dicts?kind=param` 只返回 kind=param；`?kind=bogus` → 400。
- [ ] **Step 2: 运行确认失败** — `go test ./internal/pentesttools/dicts ./internal/pentesttools/service -run 'TestDictionaryKinds|TestDict' -count=1`，预期 `ListByKind` 未定义/断言失败。
- [ ] **Step 3: 实现** — kind 字段与校验、`ListByKind`、API 过滤、内置参数 JSON。
- [ ] **Step 4: 运行确认通过** — 同命令。
- [ ] **Step 5: 包级回归** — `go test ./internal/pentesttools/dicts ./internal/pentesttools/service -count=1`。

---

### Task 2: 共享探测 client、原始请求解析与参数注入

**Files:**
- Create: `internal/pentesttools/tools/pentest/httpclient.go`
- Create: `internal/pentesttools/tools/pentest/param_discover.go`
- Modify: `internal/pentesttools/tools/pentest/dir_enum.go`（`newClient` 委托共享 helper）
- Test: `internal/pentesttools/tools/pentest/param_discover_test.go`

**Interfaces:**
- Produces:
  ```go
  func newProbeClient(proxyURL string, timeout time.Duration, threads int, followRedirects bool) (*http.Client, error)

  type paramPlacement string
  const (
      paramPlacementQuery paramPlacement = "query"
      paramPlacementForm  paramPlacement = "form"
      paramPlacementJSON  paramPlacement = "json"
      paramPlacementXML   paramPlacement = "xml"
  )

  type paramBaseRequest struct {
      Method    string
      URL       *url.URL
      Header    http.Header
      Body      []byte
      Placement paramPlacement
  }
  func buildParamBase(rawRequest, targetURL, injection string) (*paramBaseRequest, error)
  // exists=true 表示目标结构里已有同名键（跳过该候选）。
  func (b *paramBaseRequest) withParam(name, canary string) (*http.Request, bool, error)
  ```
- 解析：按 `\r\n` 或 `\n` 切分；首行 `METHOD target HTTP/x`；`k: v` 头；空行后 Body。
  `target_url` 必填（scheme+host），raw 的 path/query 优先；absolute-form 只取其 path/query。
- 头处理：删除 Host/Content-Length/Transfer-Encoding；Host 由 target_url 决定；缺省补 UA。
- `injection=auto`：有 Body 且 Content-Type 含 json/xml/urlencoded 决定；否则 GET/HEAD/DELETE → query，其他 → form。
- `withParam`：
  - query：复制 URL，query 追加 `name=canary`。
  - form：保留原 body，追加 `&name=canary`；未设置 Content-Type 时补 `application/x-www-form-urlencoded`。
  - json：解析顶层对象；已有 name → exists=true；非对象 → 错误。
  - xml：用 `encoding/xml` 校验并插入 `<name>canary</name>` 到根结束前；空 Body 包 `<root>`；name 必须匹配 `^[A-Za-z_][A-Za-z0-9_.-]*$`。
- 单测样例：GET 原始请求 + `target_url=http://127.0.0.1:8080`；POST form；JSON；XML；CRLF；absolute-form；缺 target_url 报错；JSON 已存在键 exists=true；非法 JSON/XML 报错；query/form 的 URL 编码与 XML 转义。

- [ ] **Step 1: 写失败测试** — 上述用例写在 `param_discover_test.go`，断言 `withParam` 返回的 `req.URL.RawQuery`/`req.Body`/`Content-Type`。
- [ ] **Step 2: 运行确认失败** — `go test ./internal/pentesttools/tools/pentest -run 'TestBuildParamBase|TestParamWithParam' -count=1`。
- [ ] **Step 3: 实现** — 解析、注入、共享 client；`dir_enum.go` 的 `newClient` 改为调用 `newProbeClient(..., false)`。
- [ ] **Step 4: 运行确认通过** — 同命令 + `go test ./internal/pentesttools/tools/pentest -count=1`。

---

### Task 3: 多信号检测与工具 Run

**Files:**
- Modify: `internal/pentesttools/tools/pentest/param_discover.go`
- Test: `internal/pentesttools/tools/pentest/param_discover_test.go`

**Interfaces:**
- Produces:
  ```go
  type paramRow struct {
      Param, Placement, Confidence string
      Status, BaselineStatus       int
      Length, LengthDelta          int64
      Reflected                    bool
      NewErrors                    []string
      ElapsedMS                    int64
      Evidence                     string
  }
  type paramBaseline struct {
      Status         int
      Length         int64
      ElapsedMS      int64
      Stable         bool
      LengthVariance int64
  }
  type paramSummary struct {
      Rows      []paramRow
      Baseline  paramBaseline
      Placement string
      Tested    int
      Total     int
      Notes     []string
  }
  func NewParamDiscoverTool(proxyURL string, stores ...*dicts.Store) core.Tool
  ```
- 参数：`raw_request`(text,必填)、`target_url`(string,必填)、`injection`(select:auto/query/form/json/xml,默认 auto)、`dict_id`(默认 `params-builtin`)、`wordlist`(text)、`threads`(默认10,1–50)、`timeout`(默认10)、`follow_redirects`(默认false)、`min_length_delta`(默认32)、`time_delta_ms`(默认1500)。
- 字典解析：wordlist 优先；否则 store.Get(dict_id)，要求 `Kind==param`；无 store 时仅允许内置 compiled fallback。
- 基线两次；不稳定 → 阈值取 `max(min_length_delta, 2*方差)` 并加 note。
- 每参数发送一次（连接错误记 error 不中断）；信号：canary 反射（body/headers）、status 变化、长度差、内容哈希变化（稳定基线）、新错误关键字、耗时差；置信度 high/medium/low；无信号不输出。
- Summary JSON 字段与 recon 约定一致：`rows/baseline/placement/tested/total/notes`；stdout 输出命中行。

- [ ] **Step 1: 写失败测试** — httptest 场景：
  - GET：`debug` 回显 canary → high；`page` 响应长度变化 → medium；`admin` 返回 403 → high；`id` 加入 `SQL syntax` → high；`noise` 无变化 → 不输出。
  - POST form、JSON body、XML body 各覆盖一次命中。
  - 动态响应（每次随机 token）→ baseline stable=false 且 notes 提示；不整体崩溃。
  - `follow_redirects=false` 时 302 返回 status 变化命中。
  - 字典：用 `dicts.NewStore` 保存 kind=param 字典，验证加载；`kind=path` 字典被拒；wordlist 覆盖。
- [ ] **Step 2: 运行确认失败** — `go test ./internal/pentesttools/tools/pentest -run 'TestParamDiscover' -count=1`。
- [ ] **Step 3: 实现** — worker pool、信号计算、摘要、进度；工具 Run 完成参数解析与结果组装。
- [ ] **Step 4: 运行确认通过** — 同命令 + 包级回归。

---

### Task 4: 注册、MCP 与 Agent 提示词

**Files:**
- Modify: `internal/pentesttools/service/service.go`
- Modify: `internal/pentesttools/service/mcp.go`
- Test: `internal/pentesttools/service/mcp_test.go`
- Modify: `agent/promptcatalog.go`
- Test: `agent/promptcatalog_test.go`
- Modify: `docs/pentest-tools.md`

**Interfaces:**
- 注册 `reg.Register(pentest.NewParamDiscoverTool(cfg.Proxy, dictStore))`。
- `mcpInstructions` 增加：发现隐藏参数用 `pentest_param_discover`，提供 raw_request+target_url，先 params-builtin，按 confidence 复核。
- `mcp_test.go` 的 want 列表加 `pentest_param_discover`；断言其 schema `required` 含 `raw_request`、`target_url`。
- `agent/promptcatalog.go` 的 recon 与 web 段补充该工具及使用条件。
- `agent/promptcatalog_test.go` 断言 `seeds["recon"]` 含 `pentest_param_discover`。
- `docs/pentest-tools.md` 工具表、MCP 示例、Agent 映射更新。

- [ ] **Step 1: 写失败测试** — 上述断言先失败（工具未注册/提示词未含）。
- [ ] **Step 2: 运行确认失败** — `go test ./internal/pentesttools/service -run TestMCP -count=1`、`go test ./agent -run TestPhasePromptSeeds -count=1`。
- [ ] **Step 3: 实现** 注册、instructions、提示词、文档。
- [ ] **Step 4: 运行确认通过** — 同命令 + `go test ./internal/pentesttools/service -count=1`。

---

### Task 5: 侦察工作台归一化与上下文

**Files:**
- Modify: `server/recon_normalize.go`
- Modify: `server/recon_context.go`
- Modify: `frontend/src/lib/reconTypes.ts`
- Test: `server/recon_normalize_test.go`、`server/recon_context_test.go`

**Interfaces:**
- `reconToolIDs` 增加 `pentest.scan.param-discover`。
- `normalizeRecon` 新 case：target 取 `target_url`；summary 保留
  `rows`（param/confidence/status/evidence）、`baseline`、`placement`、`tested`、`total`、`notes`。
- `reconToolLines` 新 case：`隐藏参数：debug(high)、id(medium)`（取前若干行，`reconSafe`）。
- `RECON_TOOLS` 增加 `{ id: 'pentest.scan.param-discover', label: '隐藏参数' }`。

- [ ] **Step 1: 写失败测试**：
  - `recon_normalize_test.go`：params 含 `target_url`，data 含 rows/baseline/placement/tested/total → 返回目标与 slim summary；缺 target → ok=false。
  - `recon_context_test.go`：summary rows → 行含「隐藏参数」与参数名。
- [ ] **Step 2: 运行确认失败** — `go test ./server -run 'TestNormalizeRecon|TestReconContext' -count=1`。
- [ ] **Step 3: 实现** 白名单/case/渲染/frontend 列表。
- [ ] **Step 4: 运行确认通过** — 同命令；`npx tsc --noEmit`。

---

### Task 6: 前端字典 kind（类型/管理器/调用方）

**Files:**
- Modify: `frontend/src/lib/dictionaryTypes.ts`
- Modify: `frontend/src/components/pentest/DictionaryManager.tsx`
- Modify: `frontend/src/components/pentest/panels/DirEnumPanel.tsx`
- Modify: `frontend/src/components/fuzzer/FuzzPositionsPanel.tsx`
- Test: `frontend/src/components/pentest/__tests__/dictionaryManager.test.tsx`

**Interfaces:**
- `Dictionary`/`DictionarySummary` 增加 `kind?: 'path'|'param'`；`listDictionaries(kind?: 'path'|'param')` 拼 `?kind=`。
- 管理器：顶部「目录字典 / 参数字典」切换；`kind` 状态默认 `path`；新建 ID 前缀 `dict`/`params`；保存 body 带 `kind`；列标题按 kind 显示「路径/参数」。
- `DirEnumPanel`、`FuzzPositionsPanel` 调用 `listDictionaries('path')`。

- [ ] **Step 1: 写失败测试** — `dictionaryManager.test.tsx`：
  - 切到「参数字典」→ 请求 URL 含 `kind=param`，列表显示参数字典。
  - 新建后保存 body `kind=param`、id 以 `params` 开头。
  - 切回「目录字典」→ 请求 `kind=path`。
- [ ] **Step 2: 运行确认失败** — `npx vitest run src/components/pentest/__tests__/dictionaryManager.test.tsx`。
- [ ] **Step 3: 实现** 类型/管理器/两个调用方。
- [ ] **Step 4: 运行确认通过** — 同命令 + `npx tsc --noEmit`。

---

### Task 7: 隐藏参数面板与注册

**Files:**
- Create: `frontend/src/components/pentest/panels/ParamDiscoverPanel.tsx`
- Modify: `frontend/src/components/pentest/panelRegistry.tsx`
- Test: `frontend/src/components/pentest/panels/__tests__/paramDiscoverPanel.test.tsx`

**Interfaces:**
- 导出 `deriveParamTarget(raw: string): string`（首行 absolute URL 或 Host 头 + http）。
- 面板 props 与 `DirEnumPanel` 一致（tool/job/running/onRun/onCancel/initialTarget）。
- 表单：raw_request textarea（粘贴自动预填 target_url）、target_url、dict select（param）、wordlist、injection select、threads、timeout、follow_redirects、阈值；提交参数与工具 schema 一致。
- 结果表：参数/位置/置信/状态/长度差/证据；notes 展示；JobConsole。
- `panelRegistry` 增加 `'pentest.scan.param-discover': ParamDiscoverPanel`。

- [ ] **Step 1: 写失败测试** — 面板测试：
  - mock `/api/pentest-tools/dicts?kind=param` 返回 `params-builtin`；粘贴 `GET /api/users HTTP/1.1\nHost: 127.0.0.1:8080\n\n` → target 输入自动为 `http://127.0.0.1:8080`。
  - 点击运行 → `onRun` 收到 `raw_request`、`target_url`、`dict_id`、`injection='auto'`。
  - job.data.rows 渲染参数/置信度。
- [ ] **Step 2: 运行确认失败** — `npx vitest run src/components/pentest/panels/__tests__/paramDiscoverPanel.test.tsx`。
- [ ] **Step 3: 实现** 面板 + 注册。
- [ ] **Step 4: 运行确认通过** — 同命令 + `npx tsc --noEmit`。

---

### Task 8: 全量验证与重新打包

**Files:** 无源码改动。

- [ ] **Step 1: Go 全量相关包** — `go test ./internal/pentesttools/... ./agent ./server -count=1`；`server task_admission` 等既有 flake 按基线核对，新增失败必须修复。
- [ ] **Step 2: 前端** — `cd frontend && npx vitest run && npx tsc --noEmit && npm run build`。
- [ ] **Step 3: 打包 exe** — 仓库根 `wails build`；若 `build/bin/CTF-PENTEST.exe` 正在运行，先按时间戳备份再构建；确认产物时间戳与 MCP 新工具字符串。
- [ ] **Step 4: 冒烟** — GUI 面板对授权 httptest/本地目标跑一次；MCP `tools/list` 含 `pentest_param_discover`；AI 可调用并返回 summary。
