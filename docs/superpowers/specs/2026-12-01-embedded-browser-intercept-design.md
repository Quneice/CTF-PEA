# 内嵌浏览器内核 + HTTP 拦截工作台设计（Burp Suite 模式）

日期：2026-12-01
状态：待评审
范围：desktop/ + traffic/ + server/ + frontend/
参考：CTF-NET（C:\Users\HP\Desktop\CTF-NET）已实现同类功能的部分机制

## 意图

给平台内置「一键拉起、默认走本工具代理」的浏览器内核，配合**可交互的 HTTP
拦截**（挂起 → 分析 → 修改 → 放行/丢弃）与完整历史记录，形成 Burp Suite 式的
浏览器端渗透工作流：浏览器里点，代理里拦，改完放行，历史可查，随手转重放。

## 侦察结论

**CTF-NET（参考实现）：**
- 「内嵌浏览器」= 外部 Chromium 内核窗口：`internal/browser/browser.go` 按
  便携 Chromium → Edge → Chrome → PATH 检测，专用 profile（`browser-profile/`）
  + `--proxy-server` + `--ignore-certificate-errors` + `--no-first-run` 拉起。
- 拦截契约：自建 stdlib 代理，`pending map[id]chan` + Wails 事件推送 + 按_id
  拉全量；决策 = 放行 / 修改后放行（http.ReadRequest 解析编辑文本）/ 丢弃。
- 历史仅内存 ring（500 条）；CA 支持 certutil 当前用户安装。

**本仓库（复用基础）：**
- `traffic/` 已是 go-mitmproxy MITM：SQLite 持久化 + FTS + blob + 归档，捕获
  开关联动 agent/MCP 代理（`Manager.ProxyAddr()/ProxyCACert()`）。
- go-mitmproxy v1.9.5 addon 有 `Request(*Flow)`（请求全量读完）与
  `Response(*Flow)`（响应全量读完）两个挂起点；`Request` 阶段设置 `f.Response`
  可直接代答（=丢弃/自定义响应）；WebSocket/SSE 有独立钩子（v1 直通不挂起）。
- 重放器（`RepeaterWorkbench` + `useRepeaterStore`）、流量页（`TrafficHistory`）、
  SSE 先例（server.go:3344+）均已存在。

## 目标

1. 桌面端一键启动专用浏览器（便携 Chromium 优先 → Edge → Chrome → PATH），
   专用 profile、代理自动指向本工具 MITM；捕获未开启时先自动开启捕获再拉起。
2. HTTP/HTTPS 请求与响应可交互拦截：挂起 → 查看/编辑 raw → 放行 / 修改后放行 /
   丢弃（丢弃可回自定义响应体）。
3. 拦截开关 + 简单匹配规则（host/path 包含匹配），队列上限 **200**；队列满时
   后续命中请求直接代答 503 丢弃（fail-closed）；未决挂起超时自动放行
   （默认 60s，防浏览器卡死）。
4. 拦截与浏览器流量自动进入现有流量历史（含 FTS/归档/证据链），历史与拦截项
   一键「发送到重放器」。
5. CA 一键安装（Windows certutil 当前用户 Root，无需管理员）与导出。

## 非目标

- 真·WebView2 嵌入面板（自建地址栏/tab UI，工作量大体验差，已否决）。
- WebSocket/SSE 流量的挂起拦截（v1 直通记录）。
- 便携 Chromium 的自动下载脚本（P2；离线场景后续做）。
- 多 profile / 多浏览器实例管理（v1 单实例单 profile）。
- TLS 客户端证书、上游 socks 认证等高级代理功能。

## 方案取舍（已决）

| 决策点 | 选项 | 选择与理由 |
| --- | --- | --- |
| 浏览器内核 | a) 外部 Chromium 内核窗口 b) WebView2 嵌入面板 | **a**（用户已确认）：完整浏览器 UI（地址栏/tab/DevTools）+ Win11 必有 Edge；CTF-NET 同款机制可直接移植 |
| 拦截后端 | a) 扩展 traffic/ 加 addon b) 移植 CTF-NET stdlib 代理 | **a**（用户已确认）：单代理，持久化历史/检索/证据全复用；b 会造成双流量体系 |
| 挂起点 | Requestheaders/Responseheaders vs Request/Response | **Request/Response**（body 全量缓冲后触发），挂起时可展示/编辑完整报文 |
| 推送通道 | Wails Events vs REST+SSE | **REST+SSE**：与 JobConsole/会话活动一致，浏览器模式（server-only 部署）也可用拦截页 |
| 页面归属 | 复用 /intercept vs 新页 | **新页**：/intercept 已是工具调用拦截审批，不能撞车；HTTP 拦截路由 `/http-intercept` |

## 设计

### 1. 浏览器启动器（Go，desktop 侧）

`desktop/browser.go`（沿用 desktop/pentest_tools.go 的 App 绑定模式）：

- `BrowserDetect() (BrowserInfo, error)`：按 CTF-NET 顺序检测：
  `thirdparty/chromium/chrome.exe`（exe 同目录，离线包用）→ Edge → Chrome → PATH；
  返回 {Path, Name, Source}。
- `BrowserLaunch(url string) (BrowserLaunchResult, error)`：
  1. 捕获未开启 → 自动开启捕获（复用 manager 的捕获开关，确保 MITM 在监听）；
  2. 取 `ProxyAddr()` 与 `ProxyCACert()`；
  3. profile 目录：`<DataDir>/browser-profile/`（专用，隔离日常浏览器）；
  4. 参数：`--user-data-dir`、`--proxy-server=<ProxyAddr>`、
     `--ignore-certificate-errors`（CTF 场景：MITM 重签 + 自签名靶机）、
     `--no-first-run --no-default-browser-check`，末尾附起始 URL；
  5. `exec.Command(...).Start()`，进程交给 OS，不 Wait；
  6. 记录启动的 PID（供「重启浏览器」前清理自己拉起的实例）。
- App 绑定：`BrowserDetect` / `BrowserLaunch`；服务端（Docker）模式无桌面绑定，
  拦截页仍可用（手动配代理），浏览器按钮隐藏并提示。

### 2. HTTP 拦截 addon（traffic/ 侧）

`traffic/intercept.go`：`httpIntercept` 实现 `Request(*Flow)` / `Response(*Flow)`：

- **状态**：`enabled bool`、`rules []InterceptRule`（host/path 包含匹配，空 = 全部）、
  `timeout`（默认 60s）、`maxPending`（**默认 200**）。
- **匹配**：`Request` 里判断（跳过 CONNECT 升级的隧道 flow、WebSocket/SSE flow）；
  不匹配 → 直接返回（正常转发）。
- **挂起**：命中 → 构造 pending 项（id、方向 req/resp、method、URL、状态码、
  raw 报文 = headerLines + body），注册 `chan decision`，推 SSE 事件，
  `<-time.After(timeout) | <-ch` 二选一；超时 → 自动放行原样报文。
- **决策**：`forward`（原样放行）/ `forward_modified`（解析编辑后的 raw，回写
  Header+Body，**重算 Content-Length**）/ `drop`（请求方向：设置 `f.Response`
  为 403 + 自定义体；响应方向：替换为 504 空响应）。
- **关闭拦截时**：drain 全部 pending（放行原样），与 CTF-NET 的防死锁语义一致
  （check+register 同锁，drain 在锁外）。
- **队列满（fail-closed，用户确认）**：≥200 条挂起时不再新增挂起——请求方向
  直接代答 `503 Service Unavailable`（提示体「拦截队列已满」）并丢弃；
  响应方向不挂起、原样放行（响应丢弃无意义且会破坏页面）。
- 记录：决策后 flow 继续走现有 sink 记录链路，历史自动含拦截标记
  （pending 决策写入 note）。

### 3. REST + SSE（server/）

挂在现有 traffic API 旁（GUI 经 `/api/*`，代理层已就绪）：

- `GET  /api/traffic/intercept` → 状态（enabled/rules/timeout/pending 数）
- `PUT  /api/traffic/intercept` → 更新开关/规则/超时
- `GET  /api/traffic/intercept/pending` → 挂起队列（含 raw）
- `GET  /api/traffic/intercept/pending/stream` → SSE：新增/移除/状态变更
- `POST /api/traffic/intercept/pending/{id}/decide` → body
  `{action: "forward"|"forward_modified"|"drop", raw?}`
- `GET  /api/traffic/ca.pem` → CA 证书下载；`POST /api/traffic/ca/install` →
  Windows `certutil -user -addstore -f Root <caFile>`（当前用户，无需管理员）

### 4. 前端

- **新页「HTTP 拦截」**（路由 `/http-intercept`，侧栏「功能」组，紧邻「流量」）：
  - 控制条：捕获状态徽标（关时提示并支持一键开启）、拦截开关、超时/规则编辑、
    「启动浏览器」（检测失败给出下载指引）、CA 安装/导出；
  - 挂起队列：SSE 实时列表（方向/方法/状态码/主机/路径/剩余倒计时）；
  - 报文编辑：选中项 raw 编辑器（等宽、请求/响应双向），操作 = 放行 /
    修改后放行 / 丢弃 / **发送到重放器**；
  - store：`useHttpInterceptStore`（refcounted SSE + pending 编辑副本，参考
    CTF-NET useProxyStore 的 refcount 模式）。
- **请求流转**：流量历史行与拦截项加「发送到重放器」→ `useRepeaterStore`
  新增 `importRaw(raw)` 注入草稿并切换到重放器页。
- 浏览器启动入口仅桌面构建显示（Wails runtime 探测，参考 requireWails 先例）。

### 5. 平台兼容

- 浏览器启动：Windows 优先（certutil/Edge 路径）；macOS/Linux 检测逻辑留接口
  （PATH 通用），CA 安装 v1 仅 Windows（其他平台提示手动信任）。
- server-only（Docker）：无浏览器按钮；拦截/历史/重放全部可用（外部浏览器
  手动指向代理端口）。

## 测试策略（TDD）

- `traffic/intercept_test.go`：fake flow 注入 addon —— 挂起/放行/修改放行
  （Content-Length 重算）/丢弃代答/超时自动放行/队列上限 fail-open/关闭时 drain。
- `desktop/browser`：参数构造纯函数表驱动（profile/代理/URL）；检测顺序注入
  探针函数测试。
- `server`：REST 端点 httptest（开关、pending、decide、CA 路径）；SSE 用
  httptest.Flusher 断言事件序列。
- 前端：vitest —— 拦截页（开关、队列渲染、决策按钮、清除）、repeater 注入、
  浏览器按钮的桌面/浏览器模式分支。

## 验证

- 全量 `npx vitest run` + `npx tsc --noEmit`；`go build ./...` + 新增 go 测试。
- 手工冒烟：启动浏览器 → 访问 HTTP 靶机 → 挂起 → 修改放行 → 流量页可见
  记录 → 发送到重放器重放成功；CA 安装后 HTTPS 挂起同理。
