# TUN 透明代理（托管 mihomo）实施计划

**Goal:** 在 Windows 桌面端引入托管 mihomo 的 TUN 透明代理，开启后整机 TCP/UDP/DNS（除回环、控制通道、代理端点与 LLM 例外）强制经当前全局代理/代理池出网，上游不可用即阻断。
**Architecture:** 新增 `internal/tunproxy` 生成 mihomo 配置（原生 http/https/socks5 节点 + select 组、DIRECT 例外、DNS native + DoH/DoT 经代理）并负责发现/控制协议；`server` 增加 TUN 状态机、fail-closed 转发器开关、清空上游集中门禁、代理池/LLM 同步钩子与非 LLM 独立代理回落；Windows 端通过按需 UAC 启动同一 exe 的 `--tun-helper` 模式托管 mihomo 并核验 TUN 网卡/默认路由；前端设置页新增 TunCard。
**Tech Stack:** Go 1.26、Wails v2、`gopkg.in/yaml.v3`、`golang.org/x/sys/windows`、React/Zustand/Vitest；外部受管 `mihomo.exe` + `wintun.dll`（不自动下载）。
**Spec:** `docs/superpowers/specs/2026-12-15-tun-transparent-proxy-design.md`

## Global Constraints

- 仅 Windows 桌面端实现 TUN；非 Windows 的公开接口返回 `unsupported_platform`，并保持可编译。
- 不隐式联网下载 mihomo / wintun.dll；路径解析顺序：`CTF_PENTEST_MIHOMO_PATH` → settings `tun_mihomo_path` → `<exeDir>/mihomo.exe` → `<exeDir>/build/bin/mihomo.exe` → `PATH` 的 `mihomo.exe`；`wintun.dll` 必须与 mihomo 同目录。
- 不把主程序改为管理员；仅按需 UAC 启动 `--tun-helper`，helper 控制接口只监听回环并要求 `Authorization: Bearer <token>`。
- 任何日志/API 响应不得输出 token、mihomo secret、代理凭据；状态里的上游代理必须 `maskSecrets`；配置/状态/请求文件一律 0600。
- Fail-closed：TUN 期望开启期间（`enabling/active/error`，直到显式 disable）不允许任何路径清空 `GlobalProxy()`；不允许降级直连。
- LLM 例外保留（profile base URL 主机与 LLM 代理端点/进程写 DIRECT）；其余独立代理配置（`web_search_proxy`、更新代理、搜索引擎/资产导入请求 body proxy、自定义工具 `spec.Proxy`）在 TUN 开启时忽略并回落统一出口。
- 测试不依赖真实 TUN、UAC、mihomo 或外网；全部用 fake runtime / fake builder / httptest / fixture。
- 仓库约定：`git add` 按文件清单不要目录级 `git add .`；`gofmt` 只格式化新增/重写文件，不整文件重排旧文件；不 `git stash`；不提交未跟踪的无关文件（`build/bin/*.exe`、`node_modules/`、`result.txt`、`stderr.log` 等）。
- 任务完成后按计划 commit（`git add <本任务文件清单> && git commit -m "..."`）。

## Review Focus

- 失败开放回归：任何清空 `GlobalProxy` 的入口（`/api/egress/direct`、PUT settings、导入空池、删/禁最后一个池成员、清空 active URL）在 TUN 非 disabled 时都必须被拒；对应测试在 Task 3。
- 自环：配置必须为所有远端代理端点生成 DIRECT + `nameserver-policy`，为本地回环代理进程生成 `PROCESS-NAME/PATH → DIRECT`，解析不到本地进程必须拒绝开启；对应测试在 Task 1 / Task 4。
- 秘密泄漏：节点凭据、mihomo secret、helper token 不得出现在 `/api/tun/status`、错误消息、日志中；对应测试在 Task 1 / Task 2 / Task 3。
- 假就绪：helper 不得仅凭 controller `/version` 报 `active`，必须核验 TUN 适配器与默认路由，失败返回 `tun_setup_failed`；对应测试在 Task 5。
- 残留与重启：启动时能关闭残留 helper，关闭失败进入 `stale_tun_helper` 并阻止 enable；对应测试在 Task 5。
- 例外与覆盖：LLM 主机/代理进入 DIRECT 例外；非 LLM 独立代理在 TUN 开启时回落统一出口；对应测试在 Task 4。

---

### Task 1: `internal/tunproxy` 类型、配置生成与规则断言

**Files:**
- Create: `internal/tunproxy/types.go`
- Create: `internal/tunproxy/config.go`
- Create: `internal/tunproxy/config_test.go`

**Interfaces:**
- Consumes: 无（新包）。
- Produces:
  - `type State string`（`StateDisabled/StateEnabling/StateActive/StateError/StateUnsupported`）、`type Status struct{...}`、`type RulesSummary struct{ ExemptProxyEndpoints, ExemptLocalProxyProcs, ExemptLLMHosts int }`、`type Error struct{ Code, Message string }`、`func Errorf(code, format string, a ...any) *Error`、`func CodeOf(err error) string`。
  - 错误码常量：`CodeUnsupportedPlatform="unsupported_platform"`, `CodeMihomoMissing="mihomo_missing"`, `CodeWintunMissing="wintun_missing"`, `CodeMihomoInvalid="mihomo_invalid"`, `CodeNoUpstreamProxy="no_upstream_proxy"`, `CodeLocalProxyProcessUnresolved="local_proxy_process_unresolved"`, `CodeStaleTunHelper="stale_tun_helper"`, `CodeElevationCancelled="elevation_cancelled"`, `CodeHelperFailed="helper_failed"`, `CodeStartupTimeout="startup_timeout"`, `CodeTunSetupFailed="tun_setup_failed"`, `CodeMihomoExited="mihomo_exited"`, `CodeMihomoReloadFailed="mihomo_reload_failed"`, `CodeMihomoSelectFailed="mihomo_select_failed"`, `CodeTunActiveRequiresProxy="tun_active_requires_proxy"`, `CodeTunErrorRequiresDisable="tun_error_requires_disable"`。
  - `type LocalProcess struct{ Name, Path string }`；`type ProxyEndpoint struct{ ID, URL string; Process *LocalProcess }`（LLM 代理 `ID` 可为空）。
  - `type ConfigInput struct{ ControllerAddr, Secret, DNSListenAddr string; ProxyDNS, DirectDNS []string; Pool []ProxyEndpoint; ActiveID string; LLMHosts []string; LLMProxies []ProxyEndpoint; Stack string }`。
  - `func HostFromURL(raw string) (string, error)`（只接受 http/https，返回主机名）；`func IsLoopbackHost(host string) bool`。
  - `func NodeName(entryID string) string`（`"ctfp-"` + 非 `[A-Za-z0-9._-]` 替换为 `_`）；`func RenderConfig(in ConfigInput) ([]byte, RulesSummary, error)`；`func WriteConfig(path string, data []byte) error`（MkdirAll 0700，0600 原子写）。
  - `var DefaultProxyDNS = []string{"https://223.5.5.5/dns-query"}`、`var DefaultDirectDNS = []string{"223.5.5.5"}`。

**Steps:**
- [ ] **Step 1: 写失败测试** `config_test.go`：
  - `TestRenderConfigPoolNodesAndRules`：输入含 3 条池（`http://u:p@1.2.3.4:8080`、`https://5.6.7.8:8443`、`socks5://127.0.0.1:1080` 且带 `Process:{Name:"clash-verge.exe"}`），`ActiveID` 指向第二/第三条；`LLMHosts:["api.openai.com"]`、`LLMProxies:[{URL:"http://9.9.9.9:3128"}]`。用 `yaml.Unmarshal` 到结构断言：`mode=="rule"`、`find-process-mode=="always"`、`ipv6==true`、`allow-lan==false`、`tun.enable/auto-route/auto-detect-interface/strict-route/ dns-mode=="native"/stack=="system"`、`dns.enhanced-mode=="redir-host"`、`dns.respect-rules==true`、`dns.listen==in.DNSListenAddr`、`dns.nameserver` 为 ProxyDNS、`external-controller==in.ControllerAddr` 且 `secret==in.Secret`；`proxies` 节点凭据/type/server/port/tls 正确（https 节点 `tls==true`）；`proxy-groups[0].name=="CTFP-PROXY"` 且 proxies 含全部 `NodeName(id)`；规则断言：前两条为回环 DIRECT、存在 `PROCESS-PATH` 或 `PROCESS-NAME,clash-verge.exe,DIRECT`、存在 `DOMAIN,api.openai.com,DIRECT`、`DOMAIN,9.9.9.9...` 对应 IP-CIDR 规则、存在 `NETWORK,UDP,REJECT`、最后一条为 `MATCH,CTFP-PROXY`、**不存在** `IP-CIDR,10.`/`192.168.`/`172.16.` 的 DIRECT 规则；`nameserver-policy` 含 `api.openai.com` 与 `9.9.9.9` 相关键（主机名键映射 `DirectDNS`）；`RulesSummary` 计数正确。
  - `TestRenderConfigRejectsUnresolvedLocalProxy`：池里 `http://127.0.0.1:7897` 且 `Process==nil` → `errors.As` 到 `*Error` 且 `Code==CodeLocalProxyProcessUnresolved`；非法 scheme `ftp://x:1` → `CodeMihomoInvalid`；`ActiveID` 不在 Pool → `CodeNoUpstreamProxy`。
  - `TestRenderConfigDefaultsAndIPv6Literal`：空 ProxyDNS/DirectDNS/Stack 使用默认值；`http://[::1]` 本地未解析报错；远端 IPv6 `http://[2001:db8::1]:8080` 生成 `IP-CIDR6,...,DIRECT,no-resolve`。
  - `TestNodeNameAndHostFromURL`：sanitize 与非法 URL 表驱动。
  - `TestWriteConfigPrivateAtomic`：写两次覆盖、内容一致、目录存在；`runtime.GOOS != "windows"` 时断言 perm 0600。
- [ ] **Step 2: 跑测试确认失败**：`go test ./internal/tunproxy -run 'TestRenderConfig|TestNodeName|TestWriteConfig' -v` → 编译失败（包/符号不存在）。
- [ ] **Step 3: 实现 `types.go` 与 `config.go`**：用结构体 + `yaml.v3` 渲染（规则/节点顺序确定）；`RenderConfig` 校验：Pool 非空、ActiveID 存在（空则取首项）、远端端点生成 `DOMAIN,<host>,DIRECT`（host 非 IP）或 `IP-CIDR/IP-CIDR6,<ip>/32|/128,DIRECT,no-resolve`（IP 字面量），回环端点必须有 `Process`，有 Path 时用 `PROCESS-PATH,<path>,DIRECT` 否则 `PROCESS-NAME,<name>,DIRECT`（去重）；`nameserver-policy` 仅主机名键（IP 字面量跳过），值 `DirectDNS`；`proxies` 按 `NodeName(id)` 命名并写入凭据字段；`WriteConfig` 临时文件 + rename + chmod 0600。
- [ ] **Step 4: 跑测试通过**：`go test ./internal/tunproxy -run 'TestRenderConfig|TestNodeName|TestWriteConfig' -v` 全部 PASS。
- [ ] **Step 5: Commit**：`git add internal/tunproxy/types.go internal/tunproxy/config.go internal/tunproxy/config_test.go && git commit -m "feat(tunproxy): mihomo TUN 配置生成与节点/例外规则"`。

---

### Task 2: 发现、私有状态文件与 helper 控制协议

**Files:**
- Create: `internal/tunproxy/discovery.go`, `internal/tunproxy/discovery_test.go`
- Create: `internal/tunproxy/files.go`, `internal/tunproxy/files_test.go`
- Create: `internal/tunproxy/control.go`, `internal/tunproxy/control_test.go`

**Interfaces:**
- Consumes: Task 1 的 `Errorf/Code*`、`State`。
- Produces:
  - `type BinaryInfo struct{ MihomoPath, MihomoVersion, WintunPath string }`
  - `type DiscoverDeps struct{ Getenv func(string) string; Stat func(string)(os.FileInfo,error); LookPath func(string)(string,error); Run func(ctx context.Context, name string, args ...string)([]byte,error) }`；`var DefaultDiscoverDeps`；`const MinMihomoVersion = "1.19.0"`
  - `func Discover(ctx context.Context, settingPath, exeDir string, deps DiscoverDeps) (BinaryInfo, error)`；`func ParseVersion(out string) (string, bool)`。
  - `type HelperState struct{ Port int; Token string; MihomoPID, HelperPID int; DNSAddr string; State State; ErrorCode, Error, MihomoVersion string; TUNVerified bool; UpdatedAt time.Time }`（json snake_case）
  - `type HelperRequest struct{ MihomoPath, ConfigPath, DataDir, Token, ControllerAddr, ControllerSecret, DNSListenAddr string; ParentPID, StartupTimeoutSeconds int }`
  - `func WritePrivateJSON(path string, v any) error`；`func ReadPrivateJSON(path string, v any) error`；`func RemoveFile(path string) error`
  - `type ControlStatus struct{ State State; ErrorCode, Error, DNSAddr, MihomoVersion string; MihomoPID, HelperPID int; TUNVerified bool }`
  - `type Control interface{ Status(context.Context)(ControlStatus,error); Select(context.Context,string) error; Sync(context.Context,string) error; Shutdown(context.Context) error }`
  - `type ControlBackend interface{ Status() ControlStatus; Select(context.Context,string) error; Sync(context.Context,string) error; Shutdown() }`
  - `type ControlClient struct{ BaseURL, Token string; HTTP *http.Client }`；`func NewControlClient(baseURL, token string) *ControlClient`（实现 `Control`）
  - `func NewControlHandler(token string, backend ControlBackend) http.Handler`：`GET /status`、`POST /select` body `{"node":"..."}`、`POST /sync` body `{"config_path":"..."}`、`POST /shutdown`；所有请求校验 `Authorization: Bearer <token>`，失败 401 `{"error":"unauthorized"}`；JSON 非法 400；backend 错误 502 `{"error":"..."}`。

**Steps:**
- [ ] **Step 1: 写失败测试**：
  - `discovery_test.go`：`TestDiscoverResolutionOrder`（env 路径 → settingPath → exeDir/mihomo.exe → exeDir/build/bin/mihomo.exe → LookPath，用 fake Stat/LookPath 逐级断言）；`TestDiscoverMissingWintun`（普通文件存在但同目录无 `wintun.dll` → `CodeWintunMissing`）；`TestDiscoverVersionInvalid`（Run 返回 `"Mihomo Meta v1.19.14"` 解析 `1.19.14`；输出无版本或低于 `MinMihomoVersion` → `CodeMihomoInvalid`；返回错误 → `CodeMihomoInvalid`）；`TestDiscoverMissingMihomo` → `CodeMihomoMissing`。
  - `files_test.go`：`TestPrivateJSONRoundTrip`（HelperRequest/HelperState 往返、覆盖写无残留、缺文件错误）；`TestPrivateJSONMode`（`!windows` 断言 0600；目录 0700）；`TestHelperStateNoSecretLeak` 仅验证字段序列化键名。
  - `control_test.go`：`TestControlHandlerRequiresToken`（无/错 token 401）；`TestControlClientRoundTrip`（httptest 包 `NewControlHandler` + fake backend，断言 Select/Sync/Shutdown 参数、Bearer 头、Status 返回）；`TestControlClientServerError`（backend 返回错误 → 客户端得到 error 且含 502）；`TestControlHandlerBadJSON` 400。
- [ ] **Step 2: 跑测试确认失败**：`go test ./internal/tunproxy -run 'TestDiscover|TestPrivateJSON|TestControl' -v`。
- [ ] **Step 3: 实现**：`Discover` 按顺序找文件并用 `Run(ctx, path, "-v")` 探测版本（正则 `v?(\d+\.\d+\.\d+)`，与 `MinMihomoVersion` 做三段数字比较），校验 `wintun.dll` 与 mihomo 同目录；`WritePrivateJSON` 写同目录临时文件、`Chmod 0600`、`Rename`；控制协议采用 `crypto/subtle.ConstantTimeCompare` 校验 token；`ControlClient` 所有请求带 Bearer、非 2xx 转 error。
- [ ] **Step 4: 跑测试通过**：`go test ./internal/tunproxy -run 'TestDiscover|TestPrivateJSON|TestControl' -v`。
- [ ] **Step 5: Commit**：`git add internal/tunproxy/discovery.go internal/tunproxy/discovery_test.go internal/tunproxy/files.go internal/tunproxy/files_test.go internal/tunproxy/control.go internal/tunproxy/control_test.go && git commit -m "feat(tunproxy): mihomo 发现、私有状态文件与 helper 控制协议"`。

---

### Task 3: Server TUN 状态机、fail-closed 与清空上游门禁

**Files:**
- Create: `server/tun.go`, `server/tun_test.go`
- Modify: `server/manager.go`（`Manager` 增加 `tun *tunManager`、`tunRequireProxy atomic.Bool`；`NewManager` 初始化 tun 并改 `forwardProxy.direct = func() bool { return m.forwardDirectAllowed() }`；`capture_forward.go:49-51` 同口径）
- Modify: `server/server.go`（注册 4 条路由；`putSettings` 的 `SetGlobalProxy` 错误映射 409）
- Modify: `server/egress_direct.go`（409 + body code）
- Modify: `server/proxy_pool.go`（清空上游门禁 + handler 409 映射）

**Interfaces:**
- Consumes: Task 1/2 的 `tunproxy` 类型、`RenderConfig/WriteConfig/NodeName/Error`。
- Produces:
  - `const settingTunMihomoPath = "tun_mihomo_path"`
  - `var ErrTunActiveRequiresProxy = errors.New("TUN 透明代理开启中，不能清空全局代理；请先关闭 TUN")`
  - `func (m *Manager) TunRequiresProxy() bool`；`func (m *Manager) forwardDirectAllowed() bool`（`GlobalProxy()=="" && !tunRequireProxy.Load()`）
  - `func (m *Manager) TunStatus() tunproxy.Status`；`func (m *Manager) EnableTun(ctx context.Context) (tunproxy.Status, error)`；`func (m *Manager) DisableTun(ctx context.Context) error`；`func (m *Manager) SetTunMihomoPath(path string) error`
  - `type tunRuntime interface{ Supported() bool; Discover(context.Context, string)(tunproxy.BinaryInfo,error); BuildInput(context.Context, tunproxy.BinaryInfo, string, string)(tunproxy.ConfigInput,error); Start(context.Context, tunproxy.HelperRequest)(tunproxy.Control,error); Shutdown(context.Context, tunproxy.Control) error; CleanupStale(context.Context) error }`
  - `func newTunManager(m *Manager, rt tunRuntime) *tunManager`；`func newDefaultTunRuntime(m *Manager) tunRuntime`（Task 3 先提供桩：`Supported` 按 `runtime.GOOS=="windows"`，其余返回 `tunproxy.Errorf(CodeHelperFailed, "not implemented")`，Task 5 替换实现）。
  - HTTP handlers：`getTunStatus`、`enableTun`、`disableTun`、`putTunSettings`；错误响应 `writeTunErr(w, status, code, msg)` 写 `{"error":msg,"code":code,"error_code":code}`。
  - status 增加可选 `MihomoConfiguredPath`（读 setting），供前端路径编辑；所有接口 `upstream_proxy` 经 `maskSecrets`。

**Steps:**
- [ ] **Step 1: 写失败测试** `server/tun_test.go`：
  - 辅助：`fakeTunRuntime`（可注入 Discover/BuildInput/Start/Shutdown/CleanupStale 行为，Start 返回 fake `tunproxy.Control`）与 `proxyTestManager(t)` 同包既有 helper。
  - `TestTunEnablePreconditions`：子用例：`Supported=false`→`CodeUnsupportedPlatform`；`GlobalProxy()==""`→`CodeNoUpstreamProxy`；Discover 返回 `CodeMihomoMissing`→原样码；`CleanupStale` 返回 `CodeStaleTunHelper`→原样码；每次失败后 `TunRequiresProxy()==false`、状态 `StateDisabled`。
  - `TestTunEnableDisableLifecycle`：fake 成功；断言 config 写到 `<dir>/tun/config.yaml`、`TunRequiresProxy()==true`、status `StateActive`、`Enabled==true`、UpstreamProxy 已脱敏（原 `http://u:secret@1.2.3.4:8080` 不含 `secret`）、`RulesSummary` 来自 RenderConfig、Shutdown 被调用一次；`DisableTun` 后 `StateDisabled`、`TunRequiresProxy()==false`、Shutdown 幂等不 panic。
  - `TestTunEnableActiveIsIdempotent`：已 active 再 enable 返回当前状态不重复 Start；`StateError`+期望开启时 enable 返回 `CodeTunErrorRequiresDisable`；调用 disable 后允许再 enable。
  - `TestTunForwardProxyFailClosed`：用 `newDynamicForwardProxy(func() string { return m.GlobalProxy() })` 并设 `fp.direct = func() bool { return m.forwardDirectAllowed() }`；`m.globalProxy=""`、`m.tunRequireProxy.Store(true)` 时经 fp 请求远端/非回环目标返回 502 且 header `X-CTFP-Egress-Error: proxy_unavailable`；回环 httptest 目标仍 200；`Store(false)` 后直连恢复 200；`globalProxy` 非空时仍转发上游（httptest 假代理）。
  - `TestTunBlocksClearingGlobalProxy`：`m := &Manager{globalProxy:"http://a", proxyPool:&proxyPoolState{active:"a", entries:[]proxyPoolEntry{{...ID:"a",Enabled:true,Health:"healthy",RawURL:"http://a"}}}}`，`m.tunRequireProxy.Store(true)`：`SetGlobalProxy("")`、`m.activateProxyID("", "manual-direct")`、`m.applyActiveProxyLocked("", "manual")` 均 `errors.Is(err, ErrTunActiveRequiresProxy)`；`m.tunRequireProxy.Store(false)` 后 `activateProxyID("")` 成功。
  - `TestTunHandlersStatusCodeAndSecrets`：`s := &Server{m:m}`（fake runtime active，global 含密码）：`getTunStatus` 200 且 body 不含密码/token；`setEgressDirect` 返回 409 且 JSON `code=="tun_active_requires_proxy"`；`enableTun` 在 unsupported runtime 下返回对应 non-2xx 与 `error_code`；`disableTun` 200。
  - `TestPutProxyPoolMutationsBlockedWhileTun`：复用 `proxy_pool_test.go` 的直接 handler 调用方式，覆盖 delete 最后一个成员、update 禁用最后一个成员、import 空池在 `tunRequireProxy=true` 时返回 409 且 `GlobalProxy` 不变。
  - `TestPutSettingsGlobalProxyEmptyBlockedWhileTun`：`PUT /api/settings` body `{"global_proxy":""}` 在 `tunRequireProxy=true` 时经 `s.putHandler`/直接 handler 调用断言 409 + code（参照 `egress_probe_settings_test.go` 的最小 Server 构造）。
  - `TestPutTunSettingsPersistsPath`：若 `NewManager` 可用（postgres 不可用则 `t.Skip`）保存 `tun.mihomo_path` 并在 status 的 `mihomo_configured_path` 回显；空串清除。
- [ ] **Step 2: 跑测试确认失败**：`go test ./server -run 'TestTun|TestPutProxyPoolMutationsBlockedWhileTun|TestPutSettingsGlobalProxyEmptyBlockedWhileTun' -v`。
- [ ] **Step 3: 实现**：
  - `server/tun.go`：`tunManager` 状态机（字段 `mu sync.Mutex`、`status tunproxy.Status`、`desired bool`、`ctl tunproxy.Control`、`info tunproxy.BinaryInfo`、`controllerAddr`/`dnsListenAddr`、`now func() time.Time`、`tokenFn func() (string,error)`、`pickAddr func() string`）；规则：`EnableTun` 在锁内检查幂等/error-requires-disable → 置 `enabling` + `tunRequireProxy.Store(true)` → 锁外依次 `CleanupStale`、`Discover`、`BuildInput`、`RenderConfig`、`WriteConfig`、生成 32 字节 hex token、写 `HelperRequest` JSON、带默认 20s 超时调 `rt.Start` → 成功写 `StateActive` 及 helper/mihomo pid/dns/version/rules summary（脱敏上游），失败重置 `StateDisabled/desired=false/tunRequireProxy=false` 并保留 `lastError`；`DisableTun` 取 `ctl` 调 `rt.Shutdown`，清理状态与 `tunRequireProxy=false`；锁不得跨 `BuildInput`/`Start`/`Shutdown`/网络调用持有（防止与 proxyPool.mu 死锁）。
  - 门禁：`applyActiveProxyLockedWithHealth` 在 `id==""` 分支先检查 `m.tunRequireProxy.Load()` 返回 `ErrTunActiveRequiresProxy`；`SetGlobalProxy` 在 `raw=="" && m.tunRequireProxy.Load()` 返回该错误；`setEgressDirect` 与 `proxy_pool.go` 各 handler 的写 `GlobalProxy` 失败路径用 `writeProxyMutationErr` 映射 409 + `writeTunErr`（body 含 `code`）；`putSettings` 对 `errors.Is(err, ErrTunActiveRequiresProxy)` 返回 409 + code。
  - 路由：在 `server.go` Handler 的 egress 路由附近注册 4 条 TUN 路由。
  - `tunRuntime` 接口与 `newDefaultTunRuntime` 桩（Task 5 补齐）。
- [ ] **Step 4: 跑测试通过**：`go test ./server -run 'TestTun|TestPutProxyPoolMutationsBlockedWhileTun|TestPutSettingsGlobalProxyEmptyBlockedWhileTun' -v` 与既有 `go test ./server -run 'TestProxyPool|TestEgress|TestDynamicForwardProxy'` 全绿。
- [ ] **Step 5: Commit**：`git add server/tun.go server/tun_test.go server/manager.go server/capture_forward.go server/server.go server/egress_direct.go server/proxy_pool.go && git commit -m "feat(tun): TUN 状态机、fail-closed 出口与清空上游门禁"`。

---

### Task 4: 配置输入（代理池/LLM/本地进程）、同步钩子、独立代理回落与 sidecar DNS

**Files:**
- Create: `server/tun_targets.go`, `server/tun_targets_test.go`
- Create: `internal/tunproxy/procparse.go`, `internal/tunproxy/procparse_test.go`, `internal/tunproxy/winproc_windows.go`, `internal/tunproxy/winproc_other.go`
- Modify: `server/manager.go`（`WebSearchOpts`、`TunRequiresProxy` 统一出口辅助 `tunUnifiedProxyAddr() string`）
- Modify: `server/update_settings.go`, `server/search_engines.go`, `server/asset_imports.go`, `server/customtool.go`
- Modify: `server/proxy_pool.go`, `server/server.go`, `server/server_mgmt.go`（同步钩子）
- Modify: `server/asset_probe.go`（仅注释/确认系统 DNS 走 TUN；无代码改动可省略）
- Modify: `internal/pentesttools/service/config.go`, `service.go`, `internal/pentesttools/tools/pentest/subdomain_enum.go`, `subdomain_data.go`, `subdomain_dns.go`, `subdomain_dns_test.go`（新增/修改）
- Modify: `desktop/pentest_tools.go`, `desktop/boot.go`, `desktop/pentest_tools_test.go`
- Modify: `server/tun.go`（写 `dns-state.json`、`TunDNSStatePath()`、提供本地进程解析依赖字段）

**Interfaces:**
- Consumes: Task 1-3 的 `RenderConfig/Control`、`tunManager`、`setGlobalProxy` 路径。
- Produces:
  - `internal/tunproxy`：
    - `type CommandRunner interface{ Run(context.Context, string, ...string)([]byte,error) }`；`type ExecRunner struct{}` 实现之。
    - `func ParseNetstatListeners(output string) map[int]uint32`（解析 `TCP … LISTENING` 行本地地址末尾 `:port` → PID，IPv4/IPv6 均支持）
    - `func ParseTasklistCSV(output string) map[uint32]string`（CSV 行 `"img.exe","pid",...` 或 `"img.exe","123","Console"...` → pid→image）
    - `func ResolveLocalListenerProcesses(ctx context.Context, runner CommandRunner, ports []int) (map[int]LocalProcess, error)`：一次 `netstat -ano` + 一次 `tasklist /FO CSV /NH`；任一 port 无对应 PID 或进程名 → `Errorf(CodeLocalProxyProcessUnresolved, "本地代理端口 %d 未找到监听进程")`。
  - `server`：
    - `func (m *Manager) TunDNSStatePath() string`（`<dir>/tun/dns-state.json`）；写 `{"active":bool,"dns_addr":"127.0.0.1:port"}`（`tunproxy.WritePrivateJSON`）；enable active 写 active=true，disable/失败写 active=false（或删除文件）。
    - `type llmTargets struct{ Hosts []string; Proxies []tunproxy.ProxyEndpoint }`；`func (m *Manager) llmTargets(ctx context.Context) llmTargets`（`m.pg.ListProfiles()` 全量含 `format=="jev"` 的 `BaseURL`/`Proxy` + `CTF_PENTEST_LLM_BASE_URL`/`CTF_PENTEST_LLM_PROXY`；host 用 `HostFromURL`，去重排序）。
    - `func (m *Manager) collectTunConfigInput(ctx context.Context, info tunproxy.BinaryInfo, controllerAddr, dnsListenAddr string) (tunproxy.ConfigInput, error)`：池 entries 快照（`m.proxyPoolEntries()`；保留 raw URL，`id`→`NodeName` 由渲染器映射）；对 URL 为回环主机（含 localhost/127/::1）的池条目与 LLM 代理解析监听端口并调用 `m.tunResolveLocalProcess(ctx, port)`（字段默认 `func(...) { return tunproxy.ResolveLocalListenerProcesses(ctx, tunproxy.ExecRunner{}, []int{port}) }[port]`，测试可注入）；找到则填 `Process`，否则返回 `CodeLocalProxyProcessUnresolved`；`ActiveID` 取 `m.proxyPoolActiveID()`（无池时取 `proxy-legacy`/首个）；`ProxyDNS/DirectDNS/Stack` 用默认。
    - `func (m *Manager) syncTunConfig(ctx context.Context) error`（非 enabled 直接 nil；用当前状态重建 input → RenderConfig → WriteConfig → `ctl.Sync(path)` → `ctl.Select(node)`；失败置 status `StateError` code `mihomo_reload_failed`/`mihomo_select_failed`）；`func (m *Manager) syncTunActiveSelection(ctx context.Context, entryID string) error`（仅 active 时 `ctl.Select(NodeName(entryID))`）。
    - `func (m *Manager) tunUnifiedProxyAddr() string`：`ForwardProxyAddr()` 非空则返回，否则 `GlobalProxy()`。
  - 非 LLM 回落：
    - `WebSearchOpts()`：`if m.TunRequiresProxy() { searchProxy = m.tunUnifiedProxyAddr() }`。
    - `updateClient()`：`if s.m.TunRequiresProxy() { cfg.Proxy = s.m.tunUnifiedProxyAddr() }`。
    - `engineClient` 调用点（`server/asset_imports.go:104`、`server/search_engines.go:229`）：`proxy := s.featureProxy(body.Proxy)`，`func (s *Server) featureProxy(p string) string { if s.m != nil && s.m.TunRequiresProxy() { return "" }; return p }`。
    - `httpProxyTransport(spec httpExec)`：`if s.m.TunRequiresProxy() && !spec.UseRecordingProxy { spec.Proxy = s.m.tunUnifiedProxyAddr() }`（`UseRecordingProxy` 原有 MITM/全局逻辑保留）。
  - sidecar：`service.Config` 新增 `TunDNSFile string`，flag `--tun-dns-file`；`NewSubdomainEnumTool(proxyURL string, offline bool, tunDNSFile ...string) core.Tool`（保存到 `sdSetTunDNSFile`）；`sdEffectiveResolvers() []string`（读文件 JSON `{active,dns_addr}`，active 且非空 → `[]string{dns_addr}`，否则 `sdPublicResolvers`）；`dnsExchange`/`dnsExchangeTCP` 支持 `host:port` 传入（`dnsServerAddr` helper：可 `SplitHostPort` 则原样，否则补 `:53`）。
  - `desktop`：`StartToolService(ctx, toolsDir, offline, proxy, tunDNSFile string)`、`toolServiceArgs(..., tunDNSFile)` 追加 `--tun-dns-file`；`desktop.Boot` 传 `mgr.TunDNSStatePath()`。

**Steps:**
- [ ] **Step 1: 写失败测试**：
  - `internal/tunproxy/procparse_test.go`：`TestParseNetstatListeners`（IPv4 `0.0.0.0:7897`、`127.0.0.1:7890`、IPv6 `[::]:1080` LISTENING，忽略 ESTABLISHED/UDP）；`TestParseTasklistCSV`；`TestResolveLocalListenerProcessesFixture`（fake runner 返回 fixture，命中返回 `clash-verge.exe`，缺 port 返回 `CodeLocalProxyProcessUnresolved`）。
  - `server/tun_targets_test.go`：`TestCollectTunConfigInputPoolAndLLM`：Manager 含代理池（远端+本地 `127.0.0.1:7897`）+ fake pg?（`llmTargets` 可拆出纯函数 `buildLLMTargets(profiles []*db.LLMProfile, envBase, envProxy string) llmTargets` 便于无 DB 测试；测试纯函数含 jev profile BaseURL/Proxy、去重、非法 URL 跳过）；`TestCollectRejectsUnresolvedLocalProxy`（inject resolver returning error → `CodeLocalProxyProcessUnresolved`）；`TestSyncTunConfigReloadsAndSelects`（fake Control 记录 Sync/Select，断言 config 重写、状态保持 active）；`TestTunActiveSelectionHook`（`applyActiveProxyLockedWithHealth("b")` 后 fake Control 收到 `Select(NodeName("b"))`）；`TestTunSyncErrorMarksError`（fake Sync 错误 → status error code `mihomo_reload_failed`）。
  - `server/tun_override_test.go`（可并入 `tun_targets_test.go`）：`TestNonLLMProxiesIgnoredWhileTun`（`WebSearchOpts` 忽略 `webSearchProxy` 返回统一代理；`featureProxy("http://other:1")==""`；`updateClient` 返回的统一代理（mock 需要 DB 可跳过，改为测纯 helper `effectiveUpdateProxy`）；`httpProxyTransport` 忽略 `spec.Proxy` 返回指向 forwarder 的 Proxy 函数）；`TestNonLLMProxiesRestoredWhenTunOff`。
  - sidecar tests：`internal/pentesttools/tools/pentest/subdomain_dns_test.go` 新增 `TestDNSExchangeAddrWithPort`（`dnsServerAddr("127.0.0.1:1053")=="127.0.0.1:1053"`、`dnsServerAddr("223.5.5.5")=="223.5.5.5:53"`）、`TestSDEffectiveResolversFromStateFile`（临时文件 active=true/false、缺失/损坏回退 `sdPublicResolvers`）；`service/config_test.go` 若存在补 `--tun-dns-file` 解析断言。
  - `desktop/pentest_tools_test.go` 更新 `StartToolService` 调用签名（传 `""`），新增 `TestToolServiceArgsTunDNSFile` 断言参数包含 `--tun-dns-file <path>`。
  - `server/tun_test.go` 补充 `TestTunWritesDNSStateFile`（enable active 后文件 `active:true` 且 `dns_addr` 等于状态值；disable 后 `active:false`）。
- [ ] **Step 2: 跑测试确认失败**：`go test ./internal/tunproxy ./server ./internal/pentesttools/service ./internal/pentesttools/tools/pentest ./desktop -run 'TestParseNetstat|TestResolveLocalListener|TestCollectTun|TestSyncTun|TestTunActiveSelection|TestNonLLM|TestDNSExchangeAddr|TestSDEffectiveResolvers|TestToolServiceArgsTun|TestTunWritesDNSState' -v`。
- [ ] **Step 3: 实现**：
  - `procparse.go` 解析函数（无 build tag，纯字符串）；`winproc_windows.go` 实现 `ExecRunner` 与 `ResolveLocalListenerProcesses`（命令 `netstat -ano`、`tasklist /FO CSV /NH`，Windows 下隐藏窗口可复用 `hideWindow`? internal 包无该函数，用 `exec.CommandContext` 即可，helper 侧不需要）；`winproc_other.go` 返回 `CodeUnsupportedPlatform`。
  - `server/tun_targets.go` 实现 targets 收集与同步（注意 `collectTunConfigInput` 仅读快照，不持 tun.mu 调用）。
  - 同步钩子接线：
    - `proxy_pool.go` 的 `applyActiveProxyLockedWithHealth` 在成功更新 `globalProxy`/持久化后（保持现有锁顺序安全，仅用 `m.tunRequireProxy.Load()` 快速判断）触发 `m.tunOnActiveChanged(id)`；该方法在 tun 锁外取 `ctl`，以 5s 超时调用 `ctl.Select(NodeName(id))`，失败将 TUN 状态置 `StateError` + `mihomo_select_failed`（只记录，不破坏原有代理切换结果）。
    - `importProxyPool` 在 `proxyPoolTick()` 后、`updateProxyPool`/`deleteProxyPool` 成功写入后、`SetGlobalProxy` 成功应用后调用 `s.m.syncTunConfigIfActive(ctx)`（内部 `syncTunConfig`，错误记录状态并日志，不改变 HTTP 成功结果）。
    - `applyLLM` 结尾与 `server_mgmt.go` 的 `pgSaveProfile`/`pgDeleteProfile`/`pgActivateProfile`/`pgSaveAgentSettings` 中涉及 profile 变更处调用 `s.m.syncTunConfigIfActive(context.Background())`。
  - 非 LLM 回落按接口实现；`customtool.go` 修改时保持 `UseRecordingProxy` 的 CA 逻辑。
  - sidecar DNS：`subdomain_data.go` 新增 `sdSetTunDNSFile`/`sdEffectiveResolvers`；替换所有遍历 `sdPublicResolvers` 的位置（`grep -n sdPublicResolvers`）；`subdomain_enum.go` 构造函数 setter；`service.go` 注册时传 `cfg.TunDNSFile`；`config.go` 增加 flag。
  - desktop 参数透传与 `Boot` 调用更新；`server/tun.go` 在 enable 成功/disable/失败写 `dns-state.json`。
- [ ] **Step 4: 跑测试通过**：上述命令全绿；额外跑 `go test ./server -run 'TestProxyPool|TestTun|TestNonLLM'`。
- [ ] **Step 5: Commit**：`git add server/tun_targets.go server/tun_targets_test.go server/tun.go server/tun_test.go server/manager.go server/update_settings.go server/search_engines.go server/asset_imports.go server/customtool.go server/proxy_pool.go server/server.go server/server_mgmt.go internal/tunproxy/procparse.go internal/tunproxy/procparse_test.go internal/tunproxy/winproc_windows.go internal/tunproxy/winproc_other.go internal/pentesttools/service/config.go internal/pentesttools/service/service.go internal/pentesttools/tools/pentest/subdomain_enum.go internal/pentesttools/tools/pentest/subdomain_data.go internal/pentesttools/tools/pentest/subdomain_dns.go internal/pentesttools/tools/pentest/subdomain_dns_test.go desktop/pentest_tools.go desktop/pentest_tools_test.go desktop/boot.go && git commit -m "feat(tun): 代理池/LLM 配置同步、独立代理回落与 sidecar DNS 接入"`。

---

### Task 5: Windows mihomo API、UAC helper 运行时、就绪核验与启动清理

**Files:**
- Create: `internal/tunproxy/mihomo.go`, `internal/tunproxy/mihomo_test.go`
- Create: `internal/tunproxy/launch_windows.go`, `internal/tunproxy/launch_other.go`, `internal/tunproxy/launch_test.go`
- Create: `internal/tunproxy/winroute_windows.go`, `internal/tunproxy/winroute_other.go`, `internal/tunproxy/winroute_test.go`
- Create: `desktop/tun_helper.go`, `desktop/tun_helper_windows.go`, `desktop/tun_helper_other.go`, `desktop/tun_helper_test.go`
- Create: `server/tun_runtime_default.go`, `server/tun_runtime_default_test.go`
- Modify: `main.go`（`--tun-helper` 分发）、`server/tun.go` / `server/manager.go`（真实 runtime 注入与启动清理）、`desktop/boot.go`（Stop 调 `DisableTun`）

**Interfaces:**
- Consumes: Task 1-4 的 tunproxy 类型/控制协议/配置输入。
- Produces:
  - `internal/tunproxy`：
    - `type MihomoClient struct{ BaseURL, Secret string; HTTP *http.Client }`；`func NewMihomoClient(baseURL, secret string) *MihomoClient`；`Version(ctx) (string, error)`（`GET /version`，Bearer secret，解析 `{"version":...}`）；`SelectProxy(ctx, group, node string) error`（`PUT /proxies/{group}` JSON `{"name":node}`）；`ReloadConfig(ctx, path string) error`（`PUT /configs?force=true` JSON `{"path":path}`）。
    - `func LaunchElevated(exePath string, args []string) error`（Windows `ShellExecuteW(..., "runas", ..., SW_HIDE)`；用户取消映射为 `Errorf(CodeElevationCancelled, ...)`；其他错误 `CodeHelperFailed`）；`func ClassifyLaunchError(err error) error`（可单测）。
    - `type AdapterInfo struct{ Index uint32; Name, Description string }`；`type AdapterSnapshot []AdapterInfo`；`type RouteEntry struct{ InterfaceIndex uint32; Destination netip.Prefix }`；`func VerifyTunCoverage(before, after AdapterSnapshot, routes []RouteEntry, requireIPv6 bool) error`（找出 `after` 相对 `before` 新增的适配器索引；无 → `CodeTunSetupFailed`；要求 IPv4 覆盖：存在 `InterfaceIndex==newIdx` 且 `prefix.Bits() <= 1`（含 `/0`、`/1`）的路由；`requireIPv6` 时同规则要求 IPv6 路由；否则 `CodeTunSetupFailed`）；Windows 侧 `SnapshotAdapters()`/`SnapshotRoutes()` 用 `GetAdaptersAddresses`/`GetIpForwardTable2`；`CheckTunReady(before AdapterSnapshot, requireIPv6 bool) error`。
  - helper（`desktop`）：
    - `func IsTunHelperCommand(args []string) bool`（含 `--tun-helper`）；`func RunTunHelper(args []string) int`。
    - 内部可测 loop：`type helperDeps struct{ StartMihomo func(ctx, bin, dataDir, configPath string, logw io.Writer)(pid int, wait func() error, stop func() error, err error); SnapshotAdapters func()(tunproxy.AdapterSnapshot, error); RouteEntries func()([]tunproxy.RouteEntry, error); WaitParent func(pid int) <-chan struct{}; Now func() time.Time; Backoff []time.Duration }`；`func runTunHelper(req tunproxy.HelperRequest, statePath string, deps helperDeps, ready chan<- string) int`：启动 mihomo → 轮询 `MihomoClient.Version`（超时 req.StartupTimeoutSeconds）→ `VerifyTunCoverage` → 状态 `active`/`TUNVerified=true`（失败 `error`/`tun_setup_failed`）→ 控制服务（`tunproxy.NewControlHandler(req.Token, backend)`）监听 127.0.0.1:0，写 `helper-state.json` → 看门狗（mihomo 退出按 `dep.Backoff` 1s/2s/4s 重启最多 3 次，仍失败 `error`/`mihomo_exited`）→ 父进程退出或 `/shutdown` 时停 mihomo、删状态文件、返回 0。
    - Windows `WaitParent(pid)` 用 `OpenProcess(SYNCHRONIZE|PROCESS_QUERY_LIMITED_INFORMATION)` + 等待进程句柄（非仅轮询 PID）；其他平台 stub。
  - `server/defaultTunRuntime`：
    - `Supported() bool`：`runtime.GOOS == "windows"`。
    - `Discover(ctx, settingPath)`：`os.Executable()` 取 exeDir，调用 `tunproxy.Discover(ctx, settingPath, exeDir, tunproxy.DefaultDiscoverDeps)`。
    - `BuildInput`：委托 `m.collectTunConfigInput`。
    - `Start(ctx, req)`：写 `HelperRequest` 到 `<req.DataDir>/tun/helper-request.json`；`LaunchElevated(exe, []string{"--tun-helper", reqPath})`；轮询 `helper-state.json` 读取 port/token（超时 10s，缺失 → `CodeHelperFailed`）→ `NewControlClient` → 轮询 `Status` 直到 `StateActive`/`StateError`/ctx 超时（错误码透传，超时 `CodeStartupTimeout`）→ 返回 `Control`。
    - `Shutdown(ctx, c)`：调用 `c.Shutdown`，等待 `helper-state.json` 消失或状态心跳停止（最多 5s），最多尝试强杀不可行时返回错误。
    - `CleanupStale(ctx)`：`helper-state.json` 不存在 → nil；读取并 `ControlClient.Shutdown`（3s）→ 等 5s 状态文件消失；成功删除残留 request/state 文件并返回 nil；仍存活 → `Errorf(CodeStaleTunHelper, ...)`。
- **Modify wiring**：`NewManager` 中 `m.tun = newTunManager(m, newDefaultTunRuntime(m))` 并调用 `m.tun.CleanupStaleOnStartup(context.Background())`（状态失败时置 `StateError`/启用阻止）；`main.go` 在 `wails.Run` 前：`if desktop.IsTunHelperCommand(os.Args[1:]) { os.Exit(desktop.RunTunHelper(os.Args[1:])) }`；`BootHandle.Stop` 在关闭 HTTP 后、`mgr.Close()` 前调用 `h.mgr.DisableTun(ctx)`（best effort，超时纳入总预算）。

**Steps:**
- [ ] **Step 1: 写失败测试**：
  - `internal/tunproxy/mihomo_test.go`：`TestMihomoClientVersion`（httptest 断言 GET /version 与 Bearer secret，解析 version）；`TestMihomoClientSelectProxy`（PUT `/proxies/CTFP-PROXY` body `{"name":"ctfp-b"}`）；`TestMihomoClientReloadConfig`（PUT `/configs?force=true` body `{"path":"..."}`）；非 200 返回 error。
  - `launch_test.go`：`TestClassifyLaunchError`（包含 `"canceled"`/`"cancelled"` 或 errno 1223 → `CodeElevationCancelled`；其他 → `CodeHelperFailed`）；非 Windows 下 `LaunchElevated` 返回 `CodeUnsupportedPlatform`。
  - `winroute_test.go`：`TestVerifyTunCoverage` 表驱动：新增适配器 + 0.0.0.0/1 & 128.0.0.0/1 指向它 → nil；无新增适配器 → `CodeTunSetupFailed`；路由指向旧适配器 → 失败；`requireIPv6=true` 缺 `::/1`+`8000::/1` → 失败；提供后通过；`/0` 默认路由也算覆盖。
  - `desktop/tun_helper_test.go`：用 fake deps（fake mihomo process 返回 pid/wait/stop + fake snapshot/routes + fake parent channel + 短 backoff）跑 `runTunHelper`：成功路径写 `helper-state.json` 为 active 且 TUNVerified=true，收到 shutdown 后 stop 被调用、状态文件删除；readiness 失败（VerifyTunCoverage 失败）→ 状态 error `tun_setup_failed`；mihomo 异常退出两次后重启成功计数；连续失败 → `mihomo_exited`；控制接口带 token（复用 httptest 请求 state port）。
  - `server/tun_runtime_default_test.go`：`TestDefaultTunRuntimeUnsupportedOnNonWindows`（按当前 GOOS 条件断言）或注入 `supportedFn`；`TestCleanupStaleShutsDownHelper`（写 helper-state.json 指向 fake control httptest server，调用 `defaultTunRuntime{m}.CleanupStale`，断言调用 shutdown 且临时文件删除）；`TestCleanupStaleAliveReturnsStaleError`（fake server 返回错误/忽略 → `CodeStaleTunHelper`）；`TestStartTimeout`（fake LaunchElevated? 通过注入 `launchFn`，state 文件不出现 / status 一直 enabling → `CodeStartupTimeout`）。为可测，defaultTunRuntime 增加可注入字段 `launch func(string, []string) error`、`exePath func() (string,error)`、`now` 等。
- [ ] **Step 2: 跑测试确认失败**：`go test ./internal/tunproxy ./desktop ./server -run 'TestMihomoClient|TestClassifyLaunch|TestVerifyTunCoverage|TestRunTunHelper|TestCleanupStale|TestStartTimeout|TestDefaultTunRuntime' -v`。
- [ ] **Step 3: 实现**：
  - `internal/tunproxy/mihomo.go` 客户端；`launch_windows.go` 用 `windows.NewLazySystemDLL` 之外优先 `windows.ShellExecute`（`windows.UTF16PtrFromString`，`SW_HIDE`），错误分类；`launch_other.go` 返回 unsupported。
  - `winroute_windows.go` 实现 `SnapshotAdapters`（`GetAdaptersAddresses` 遍历 `IpAdapterAddresses.Next`，取 `IfIndex`/`FriendlyName`/`Description`；`x/sys/windows` 类型）与 `SnapshotRoutes`（`GetIpForwardTable2(windows.AF_INET)`/`AF_INET6` 遍历 `MibIpForwardTable2` 行取 `InterfaceIndex`/`DestinationPrefix`）；`CheckTunReady` 组合；`winroute_other.go` stub。若字段访问细节需按 `types_windows.go` 实际字段名调整，保持签名不变。
  - `desktop/tun_helper.go` 实现 `runTunHelper`：请求读取/删除、`MkdirAll(DataDir/tun)`、打开 `mihomo.log`（启动时若 >5MB 截断）、`StartMihomo` 默认用 `exec.CommandContext` 执行 `<bin> -d <dir> -f <cfg>` 并隐藏窗口（`syscall.SysProcAttr{HideWindow:true}`）、把 stdout/stderr 写入日志文件；controller 就绪轮询用 `MihomoClient.Version`（从 `HelperRequest.ControllerAddr/ControllerSecret` 构建）；控制 backend 实现 `Status/Select/Sync/Shutdown`：`Select`/`Sync` 调 `MihomoClient.SelectProxy("CTFP-PROXY", node)` / `ReloadConfig(path)`（`Sync` 先校验 `configPath` 位于 `DataDir/tun` 下）；看门狗与 parent watcher；状态每次变更 `WritePrivateJSON(statePath, HandlerState)`；退出删除状态文件。`tun_helper_windows.go` 用 `windows.OpenProcess`/`WaitForSingleObject` 实现 `WaitParent`，`tun_helper_other.go` stub。
  - `main.go` helper 分发；`server/tun_runtime_default.go` 实现 runtime 接口并注入 `NewManager`；`server/tun.go` 增加 `CleanupStaleOnStartup`（调用 `rt.CleanupStale`，失败置 `StateError`/`CodeStaleTunHelper` 且 `Enabled=false`，阻止 Enable）；`desktop/boot.go` Stop 调 `DisableTun`。
- [ ] **Step 4: 跑测试通过**：上述命令 + `go test ./server -run 'TestTun'` + `go build ./...`（若 Wails embed 需要前端 dist，可 `go test ./desktop ./server ./internal/...`）。
- [ ] **Step 5: Commit**：`git add internal/tunproxy/mihomo.go internal/tunproxy/mihomo_test.go internal/tunproxy/launch_windows.go internal/tunproxy/launch_other.go internal/tunproxy/launch_test.go internal/tunproxy/winroute_windows.go internal/tunproxy/winroute_other.go internal/tunproxy/winroute_test.go desktop/tun_helper.go desktop/tun_helper_windows.go desktop/tun_helper_other.go desktop/tun_helper_test.go server/tun_runtime_default.go server/tun_runtime_default_test.go server/tun.go server/tun_test.go server/manager.go desktop/boot.go main.go && git commit -m "feat(tun): Windows UAC helper、mihomo 托管、就绪核验与残留清理"`。

---

### Task 6: 前端 TunCard 与 store

**Files:**
- Modify: `frontend/src/lib/types.ts`
- Create: `frontend/src/stores/useTunStore.ts`, `frontend/src/stores/__tests__/tun.test.ts`
- Create: `frontend/src/components/settings/TunCard.tsx`, `frontend/src/components/settings/__tests__/TunCard.test.tsx`
- Modify: `frontend/src/pages/SystemSettingsPage.tsx`

**Interfaces:**
- Consumes: 后端 `GET /api/tun/status`、`POST /api/tun/enable`、`POST /api/tun/disable`、`PUT /api/tun/settings {mihomo_path}`；错误响应 `{error, code}` 由 `ApiError.code` 读取。
- Produces:
  - `types.ts`：`TunRulesSummary`、`TunStatus`（字段与后端 snake_case JSON 对齐：`supported, enabled, state, error_code?, error?, mihomo_path?, mihomo_configured_path?, mihomo_version?, wintun_ok, helper_pid?, mihomo_pid?, dns_addr?, upstream_proxy?, rules_summary, since?`）。
  - `useTunStore`：`status: TunStatus|null`、`loading`、`busy`、`error:string|null`、`errorCode:string|null`、`load()`、`enable()`、`disable()`、`saveMihomoPath(path)`、`reset()`。
  - `TunCard` 组件默认导出；使用现有 `SettingsCard`/`Switch`/`useToastStore` 风格（参考 `ProxyPoolCard.tsx`）。

**Steps:**
- [ ] **Step 1: 写失败测试**：
  - `tun.test.ts`：mock `fetch`：`GET /api/tun/status` 映射到 `status`；`enable()` `POST /api/tun/enable` 成功回填 active 状态；`disable()` POST；`saveMihomoPath("C:/bin/mihomo.exe")` `PUT /api/tun/settings` body `{"mihomo_path":"..."}`；服务端 409 `{error:"...", code:"tun_active_requires_proxy"}` → store `errorCode==="tun_active_requires_proxy"` 且 `error` 非空。
  - `TunCard.test.tsx`：mock store 或 fetch：active 时展示 `active` 徽标、mihomo 版本、`wintun_ok`、helper/mihomo pid、DNS 地址、上游脱敏值、例外计数；点击开启先 `window.confirm`（取消不调用 enable，确认后调用）；错误状态展示 `error_code` 与错误文本并显示关闭按钮；unsupported 时开关禁用/提示。
- [ ] **Step 2: 跑测试确认失败**：`cd frontend && npx vitest run src/stores/__tests__/tun.test.ts src/components/settings/__tests__/TunCard.test.tsx`。
- [ ] **Step 3: 实现**：
  - `types.ts` 增加接口；`useTunStore` 调用 `api`，错误从 `ApiError` 取 `message/code` 并 `throw`（供组件 toast）。
  - `TunCard`：挂载 `load()` 并每 3s 轮询（`document.visibilityState === 'visible'` 才刷，监听 `visibilitychange` 清理）；开启前 `window.confirm('开启后整机流量将被 TUN 接管并弹出管理员授权；非 DNS UDP 将被阻断，代理不可用时直接阻断不会直连；LLM 保持现有直连/专用代理策略；mihomo/helper 异常退出时可能短暂恢复直连。继续？')`；路径输入框初值 `status.mihomo_configured_path || status.mihomo_path || ''` + 保存按钮；展示状态/错误/diagnostics/rules summary；`busy` 期间禁用操作；`state==='error'` 提供关闭按钮调用 `disable()`；`window.confirm` 仅开启时调用。
  - `SystemSettingsPage.tsx` 引入并在 `<ProxyPoolCard />` 后渲染 `<TunCard />`。
- [ ] **Step 4: 跑测试通过**：`cd frontend && npx vitest run src/stores/__tests__/tun.test.ts src/components/settings/__tests__/TunCard.test.tsx` 与 `npm run build`（tsc + vite）通过。
- [ ] **Step 5: Commit**：`git add frontend/src/lib/types.ts frontend/src/stores/useTunStore.ts frontend/src/stores/__tests__/tun.test.ts frontend/src/components/settings/TunCard.tsx frontend/src/components/settings/__tests__/TunCard.test.tsx frontend/src/pages/SystemSettingsPage.tsx && git commit -m "feat(ui): 系统设置新增 TUN 透明代理卡片与状态轮询"`。

---

### Task 7: 文档与集成验证

**Files:**
- Modify: `README.md`（在出口代理/协议池相关章节后新增「TUN 透明代理（整机）」小节：使用前提 `mihomo.exe` + 同目录 `wintun.dll`、路径解析顺序/设置项、管理员 UAC、整机接管与回环/控制通道/LLM 例外、非 DNS UDP 阻断、原始 UDP 53 行为、fail-closed 与清空代理门禁、LLM 例外说明、mihomo/helper 崩溃短暂直连已知限制、关闭/退出恢复、非 Windows 不支持）
- Modify: `CHANGELOG.md`（按现有最近版本标题追加一条 `feat(tun): ...` 摘要，不改动既有条目）

**Steps:**
- [ ] **Step 1: 写文档**：按上述内容更新 README/CHANGELOG；不要把未实现的能力写成已支持（尤其 kill switch、UDP-over-proxy、Linux TUN）。
- [ ] **Step 2: 跑受影响包全量测试**：`go test ./internal/tunproxy ./server ./desktop ./internal/pentesttools/...`（如遇既有负载 flaky 先基线对照，记录结果）；`cd frontend && npm test`（或至少 tun 测试 + `npm run build`）。
- [ ] **Step 3: 静态检查**：对新文件运行 `gofmt -l internal/tunproxy server/tun*.go desktop/tun_helper*.go` 确认空输出；`go vet ./internal/tunproxy ./server ./desktop`。
- [ ] **Step 4: 手工验收待办**：把 spec §5.2 的 10 条 Windows 真机验收（真实 mihomo/wintun/UAC/代理池/LLM 例外/路由恢复）整理成简短 checklist 写入 README 或 PR 描述，明确需在 Windows 管理员会话中人工执行（自动化测试不覆盖真实 TUN）。
- [ ] **Step 5: Commit**：`git add README.md CHANGELOG.md && git commit -m "docs(tun): 补充 TUN 透明代理使用说明与限制"`。

---

## Self-Review Notes

- Spec 覆盖：配置/节点/规则（Task 1）、发现/文件/控制协议（Task 2）、状态机/API/fail-closed/清空门禁（Task 3）、配置输入/同步钩子/LLM 例外/非 LLM 回落/sidecar DNS（Task 4）、mihomo API/UAC helper/就绪核验/残留清理/Boot 生命周期（Task 5）、前端卡片（Task 6）、文档与验收（Task 7）。
- 类型一致性：`ProxyEndpoint`/`ConfigInput`/`Control`/`ControlBackend` 在各任务接口块统一；`NodeName` 在 server 同步钩子与 RenderConfig 共用。
- 已知实现阶段校准项（按 spec §6）：mihomo `dns-mode: native`/`strict-route`/`find-process-mode` 字段与版本、`MinMihomoVersion`、Windows 路由/适配器字段名、`ShellExecute` 取消错误码；实现时以真机/锁定 mihomo 版本验证并在必要时只调整常量/字段映射，不改公开签名与语义。
