# 内嵌浏览器 + HTTP 拦截工作台 实施计划

**Goal:** 一键拉起走本工具 MITM 代理的专用浏览器，HTTP/HTTPS 请求响应可挂起-分析-修改-放行/丢弃，自动入流量历史并可转重放。
**Architecture:** go-mitmproxy 新增拦截 addon（`Request`/`Response` 全量缓冲点挂起）→ Traffic 暴露状态与决策 API → server 加 REST+SSE 端点 → 桌面绑定外部 Chromium 启动器 → React 拦截页 + 重放器注入。
**Tech Stack:** Go（go-mitmproxy v1.9.5 addon、net/http SSE、certutil）、React/Vite/zustand、vitest。
**Spec:** `docs/superpowers/specs/2026-12-01-embedded-browser-intercept-design.md`

## Global Constraints

- 队列上限 **200**；队列满 fail-closed：请求方向代答 `503`（体含「拦截队列已满」）并丢弃，响应方向不挂起原样放行
- 未决挂起超时自动放行，默认 **60s**
- 跳过 CONNECT 隧道 flow、WebSocket/SSE flow（不挂起，走现有记录）
- HTTP 页面路由 `/http-intercept`（`/intercept` 已被工具审批占用）；推送用 REST+SSE，不用 Wails 事件
- 决策 `forward_modified` 后**重算 Content-Length**
- 关闭拦截时 drain 全部挂起（原样放行）；check+register 同锁，drain 在锁外
- Go 测试带 `-race`；前端 vitest 全量 + `npx tsc --noEmit` 必须绿

## Review Focus

1. **决策/超时/断连竞态死锁**（flow 的 goroutine 等一个永远不会来的 decision）→ Task 1 的 `-race` 竞态用例：decide 与 timeout 并发只允许一个胜出（chan 关闭或 sync.Once）
2. **修改后 Content-Length 不一致** → Task 1 断言重算后的头值
3. **CONNECT/WebSocket/SSE 被误挂起**（浏览器整页冻结）→ Task 1 跳过逻辑用例
4. **SSE 订阅泄漏**（页面关了推送 goroutine 不退）→ Task 3 取消语义测试 + Task 5 refcount 用例
5. **队列满语义回归**（误改成 fail-open）→ Task 1 满队列用例断言 503 代答

---

### Task 1: 拦截 addon 核心（traffic/intercept.go）

**Files:**
- Create: `traffic/intercept.go`
- Test: `traffic/intercept_test.go`

**Interfaces:**
- Consumes: `mproxy.Flow`（`f.Request.Raw()/Header/Body`、`f.Response.StatusCode/Header/Body`、`f.WebSocket`、`f.SSE`）
- Produces:
  - `type InterceptRule struct{ Host, Path string }`
  - `type InterceptDirection string`（`"request"|"response"`）
  - `type PendingEntry struct{ ID string; Direction InterceptDirection; Method, URL string; StatusCode int; Raw []byte; CreatedAt time.Time; Deadline time.Time }`
  - `type InterceptState struct{ Enabled bool; Rules []InterceptRule; TimeoutSeconds int; MaxPending int; PendingCount int }`
  - `type HttpIntercept struct` — 方法：`State() InterceptState`、`SetConfig(enabled bool, rules []InterceptRule, timeoutSeconds int)`、`PendingSnapshot() []PendingEntry`、`Decide(id, action string, raw []byte) error`（action ∈ `forward|forward_modified|drop|send_to_repeater?` 否——重放在前端做）、`Subscribe() (<-chan struct{}, func())`
  - addon 钩子：`Request(*mproxy.Flow)` / `Response(*mproxy.Flow)`

- [ ] **Step 1: 失败测试** `traffic/intercept_test.go`——直接构造 `HttpIntercept`（`newIntercept(60*time.Second, 200)`）+ fake flow（构造 `mproxy.Flow{Request: &mproxy.Request{...}}`，Header/Body 手填）：
  - `TestRequestHoldAndForward`：enabled+规则命中 → `Request(f)` 阻塞 → goroutine `Decide(id,"forward",nil)` → 返回且 flow 未变
  - `TestRequestForwardModifiedRecalculatesContentLength`：decide 带 raw（体改成不同长度）→ `f.Request.Header.Get("Content-Length")` == 新长度，Body == 新体
  - `TestRequestDropReplies403`：decide `"drop"` → `f.Response != nil && f.Response.StatusCode == 403`
  - `TestResponseDropReplaces504`：response 方向 drop → StatusCode 504
  - `TestQueueFullDropsWith503`：塞满 200 条（用 pendingDecision 手动占位）→ 新请求 `Request(f)` 立即返回且 `f.Response.StatusCode == 503`、体含 `拦截队列已满`
  - `TestQueueFullResponsePassesThrough`：响应方向满队列 → 直接返回、无 f.Response、未入队
  - `TestTimeoutAutoForward`：timeout=50ms → 不 decide，自动返回原样
  - `TestSkipsConnectWebSocketSSE`：`Method==CONNECT`、`f.WebSocket!=nil`、`f.SSE!=nil` 三种 flow → 立即返回、不入队
  - `TestDisableDrainsPending`：挂起 1 条 → `SetConfig(false, ...)` → 原 flow goroutine 放行、Pending 清空
  - `TestDecideUnknownIDErrors`
- [ ] **Step 2:** `go test -race ./traffic/ -run TestRequest -count=1` 确认编译失败（HttpIntercept 未定义）
- [ ] **Step 3:** 实现——挂起核心：`sync.Mutex` 状态 + `map[string]*pendingInternal{entry, ch chan struct{}, decided bool, decision}`；`hold(f, dir)`：`ch` 注册后锁外 `select { <-ch / <-time.After(timeout) }`，唤醒后锁内取决策（`decided` 用锁保证 decide 与 timeout 只有一方生效）；`applyDecision` 写回 flow（forward_modified：`http.ReadRequest(bytes.NewReader(raw))` 解析→回写 Method/URL/Header/Body+Content-Length；请求方向 drop：`f.Response = &mproxy.Response{StatusCode:403,...}`；响应方向 drop：改 `f.Response.StatusCode=504` 清 Body）。规则匹配：`hostContains && pathContains`，规则集为空 = 全部
- [ ] **Step 4:** `go test -race ./traffic/ -count=1` 全绿
- [ ] **Step 5:** Commit `feat(traffic): HTTP 拦截 addon（挂起/修改/丢弃/超时/满队列）`

### Task 2: 接入 Traffic（traffic/traffic.go）

**Files:**
- Modify: `traffic/traffic.go`（Open 处 + 新方法）
- Test: `traffic/intercept_test.go`（追加）

**Interfaces:**
- Produces: `(*Traffic).Intercept() *HttpIntercept`（proxy 未启用时仍返回实例，server 层用 `Traffic()==nil` 判断禁用）

- [ ] **Step 1: 失败测试**——参照 `traffic_test.go` 现有 Open 启动模式（临时目录+空闲端口）：`TestOpenWiresIntercept` → `t.Intercept()` 非 nil、`State()` 默认 `{Enabled:false, TimeoutSeconds:60, MaxPending:200}`
- [ ] **Step 2:** 运行确认失败（方法不存在）
- [ ] **Step 3:** `Open` 里 `ic := newIntercept(...)`；`p.AddAddon(ic)`（加在 sink 之后）；`Traffic.intercept = ic`；新增 `func (t *Traffic) Intercept() *HttpIntercept`
- [ ] **Step 4:** `go test -race ./traffic/ -count=1` 绿
- [ ] **Step 5:** Commit `feat(traffic): Traffic 暴露拦截控制器`

### Task 3: REST + SSE 端点（server/server.go）

**Files:**
- Modify: `server/server.go`（路由注册 ~1027 行处 + handlers 新文件建议 `server/traffic_intercept.go`）
- Test: `server/traffic_intercept_test.go`

**Interfaces:**
- Consumes: `s.m.Traffic()`（manager.go:1038）、`s.m.ProxyCACert()`、`s.m.SetTrafficEnabled(bool)`（manager.go:704）、Task 1 的 `InterceptState/PendingSnapshot/Decide/Subscribe`
- Produces: 路由 `GET|PUT /api/traffic/intercept`、`GET /api/traffic/intercept/pending`、`GET /api/traffic/intercept/pending/stream`（SSE）、`POST /api/traffic/intercept/pending/{id}/decide`、`GET /api/traffic/ca.pem`、`POST /api/traffic/ca/install`

- [ ] **Step 1: 失败测试**——httptest + fake manager 面板（参照 server 包现有 traffic handler 测试的构造方式；若无先例则用接口/闭包注入 fake traffic）：
  - `TestGetPutInterceptState`：PUT `{enabled:true,rules:[{host:"example"}],timeout:30}` → GET 回读一致，MaxPending==200
  - `TestPendingListAndDecide`：注入 fake pending（经 addon 或直接操作 fake）→ GET 列表含 raw；POST decide `forward_modified` 带新 raw → 后续 flow 按新值放行（fake 流）+ 未知 id → 404
  - `TestPendingStreamSSE`：connect → 触发一次 enqueue → 断言收到 `event: pending` 数据帧；`cancel()` 后订阅 goroutine 退出（Review Focus 4）
  - `TestCAPemDownload`、`TestCAInstallRequiresWindowsAndCert`（非 windows / cert 为空 → 400）
  - `Traffic()==nil` → 全部端点 503
- [ ] **Step 2:** 运行确认失败
- [ ] **Step 3:** 实现——SSE 用 `Subscribe()` 广播 chan + 连接时先发全量快照；decide body `{"action":"...","raw":"..."}`（raw 为字符串，UTF-8 文本报文）；certutil 命令 `certutil -user -addstore -f Root <caFile>`，仅 `runtime.GOOS=="windows"`
- [ ] **Step 4:** `go test -race ./server/ -run TestIntercept -count=1` + `go test -race ./server/ -count=1` 绿
- [ ] **Step 5:** Commit `feat(server): HTTP 拦截 REST/SSE 端点与 CA 安装`

### Task 4: 浏览器启动器（desktop/browser.go + app.go 绑定）

**Files:**
- Create: `desktop/browser.go`
- Modify: `app.go`（App 方法绑定，main.go:39 `Bind` 已含 app 无需改）
- Test: `desktop/browser_test.go`

**Interfaces:**
- Consumes: `m.SetTrafficEnabled(true)`、`m.ProxyAddr()`、`m.ProxyCACert()`、`m.Traffic()`；App 现有 manager 引用（app.go 已持有，见 `BackendAddr()` 先例）
- Produces: App 绑定方法 `BrowserDetect() BrowserInfo`、`BrowserLaunch(url string) (BrowserLaunchResult, error)`；`type BrowserInfo struct{ Path, Name, Source string }`、`type BrowserLaunchResult struct{ BrowserPath, ProfileDir, ProxyAddr string; Pid int }`

- [ ] **Step 1: 失败测试**：
  - `TestBuildArgs` 表驱动：断言含 `--user-data-dir=<profile>`、`--proxy-server=<addr>`、`--ignore-certificate-errors`、`--no-first-run`、`--no-default-browser-check`，最后一个元素 == 起始 URL
  - `TestDetectOrder`：注入候选探针（函数切片 `[]BrowserCandidate{Name, Path, Probe func() bool}`）→ 依次命中便携 Chromium → Edge → Chrome → PATH；全无 → error
  - `TestLaunchEnablesCaptureFirst`：fake capture getter/setter → 初始 off → Launch 先调 setter(true) 再取 ProxyAddr
- [ ] **Step 2:** `go test ./desktop/ -count=1` 确认失败
- [ ] **Step 3:** 实现——候选顺序 `thirdparty/chromium/chrome.exe`（exe 同目录 + cwd）→ Edge（Program Files 常见路径）→ Chrome（LOCALAPPDATA/Program Files）→ `exec.LookPath("msedge"/"chrome"/"chromium")`；profile：`<DataDir>/browser-profile`；`exec.Command(path, args...).Start()` 不 Wait，记录 Pid；真实方法从 App 取 manager（捕获关 → `SetTrafficEnabled(true)` 后再读 `ProxyAddr()`）
- [ ] **Step 4:** `go build ./...` + `go test ./desktop/ -count=1` 绿
- [ ] **Step 5:** Commit `feat(desktop): 专用浏览器启动器（代理指向 MITM）`

### Task 5: 前端（store + 页面 + 路由 + 侧栏 + 重放注入）

**Files:**
- Create: `frontend/src/stores/useHttpInterceptStore.ts`、`frontend/src/pages/HttpInterceptPage.tsx`、`frontend/src/components/httpintercept/InterceptControlBar.tsx`、`frontend/src/components/httpintercept/PendingQueue.tsx`、`frontend/src/components/httpintercept/RawMessageEditor.tsx`
- Modify: `frontend/src/router/index.tsx`（lazy 路由 `/http-intercept`）、`frontend/src/layouts/AppLayout.tsx`（功能组加「HTTP 拦截」，icon `CirclePause`，置于「流量」后）、`frontend/src/stores/useRepeaterStore.ts`（新增 `importRaw(raw)` = `setRequestText(raw)`）、流量历史组件（TrafficHistory 行操作加「发送到重放器」）、`frontend/src/lib/api.ts`（拦截端点客户端，若该文件是 API 层；以 `useTrafficStore.ts` 的请求写法为准）
- Test: `frontend/src/stores/__tests__/useHttpInterceptStore.test.ts`、`frontend/src/pages/__tests__/httpInterceptPage.test.tsx`、`frontend/src/stores/__tests__/useRepeaterStore.test.ts`（追加）

**Interfaces:**
- Consumes: Task 3 全部端点；Wails 绑定调用方式以现有前端调用 App 绑定的写法为准（先 grep `BrowserDetect|SelectDirectory` 在 frontend 的调用先例；浏览器按钮包 try/catch，非桌面运行时提示）
- Produces: `useHttpInterceptStore`（`state/enabled/rules/timeout/pending[]/selectedId/drafts`；actions `load() toggle() saveConfig(rules,timeout) decide(id,action) select(id) setDraft(id,raw)`；SSE refcount：`acquire()/release()`）；`useRepeaterStore.importRaw(raw: string)`

- [ ] **Step 1: 失败测试**：
  - store：`load` 拉状态+队列；`decide` 成功后该项移出 pending；SSE `pending` 事件入列、`removed` 事件出列；`acquire/release` 两次后 EventSource 关闭（refcount 归零，Review Focus 4）
  - 页面：渲染控制条（拦截开关、超时输入、启动浏览器按钮、CA 安装按钮）；pending 两项渲染队列行（方法/URL/方向/倒计时）；选中项显示 raw 编辑器；点击「修改后放行」调 decide 带草稿；点击「发送到重放器」→ `useRepeaterStore` 请求文本更新 + `navigate('/repeater')`（mock router）
  - repeater：`importRaw` 设置 requestText
- [ ] **Step 2:** `npx vitest run src/stores/__tests__/useHttpInterceptStore.test.ts src/pages/__tests__/httpInterceptPage.test.tsx` 确认失败
- [ ] **Step 3:** 实现——SSE 用 `EventSource('/api/traffic/intercept/pending/stream')`；倒计时用 `Deadline` 每秒重渲染；浏览器按钮调 Wails 绑定（失败显示检测错误与下载指引）；非桌面构建隐藏按钮（运行时探测，参照现有 wails 探测先例；若无先例用 `window.runtime` 存在性判断）
- [ ] **Step 4:** `npx vitest run` 全量 + `npx tsc --noEmit` 绿
- [ ] **Step 5:** Commit `feat(ui): HTTP 拦截工作台与浏览器启动入口`

### Task 6: 文档与冒烟

**Files:**
- Modify: `docs/pentest-tools.md`（§5 REST 清单 + 使用说明）、`CHANGELOG.md`（Unreleased）、spec 状态行改「已实施」

- [ ] **Step 1:** 文档更新（端点清单、桌面使用说明、离线/CA 说明）
- [ ] **Step 2:** `go build ./... && go vet ./traffic/ ./server/ ./desktop/`；前端全量测试+tsc 复跑
- [ ] **Step 3:** `go build -o build/bin/pentest-tools.exe ./cmd/pentest-tools && wails build`（构建产物交给用户冒烟）
- [ ] **Step 4:** Commit `docs: 内嵌浏览器与 HTTP 拦截说明`

## Self-Review

- Spec 覆盖：浏览器启动（Task 4）、拦截/规则/超时/队列满（Task 1）、REST+SSE+CA（Task 3）、前端页+重放流转（Task 5）、流量自动入历史（Task 1 决策后走现有 sink，无需独立任务）、文档（Task 6）——无缺口
- 类型一致：`InterceptState/PendingEntry/Decide` 在 Task 1/3/5 三处签名一致；`importRaw` 复用 `setRequestText`
- Review Focus 5 条各有归属测试
- 比例：6 任务，与 spec 规模匹配
