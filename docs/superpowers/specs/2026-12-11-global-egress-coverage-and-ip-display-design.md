# 全局代理全覆盖 + 实时出口 IP 展示设计

日期：2026-12-11
状态：已实施（2026-12-11）

## 1. 背景与目标

当前「全局出口代理」只在部分链路生效：开启流量捕获时它是 MITM 的上游；关闭捕获时注入 agent Bash 环境与 WebFetch。其余平台出网路径（资产探活、资产导入引擎、MCP HTTP、通知、自更新、渗透工具 sidecar 等）各自直连，与设置页「所有目标流量经此代理出网」的承诺不一致。

目标：

1. **除 LLM 流量外，平台发起的所有可代理出网流量默认走全局代理**；显式配置的独立代理优先（LLM profile proxy、web_search_proxy、更新代理）。
2. **原始 TCP 工具（SSH/nc/端口扫描/反弹 shell）采用「原生代理参数 + 告警」策略**（已确认）：能配代理的用各工具原生参数，不支持的保持直连，并在执行链路和界面上明确告警，绝不静默。
3. **页面实时显示当前实际出口 IP**：全站顶栏常驻，按当前真实链路（捕获开/关、有无全局代理）探测，而不是分别显示直连/代理两个值。
4. LLM 流量保持独立：`llmhttp.NewClient` 在 profile 未配代理时显式 `Proxy=nil`，不受进程环境变量影响（现状已满足）。

## 2. 现状核查（2026-12-11 实测 + 代码矩阵）

实测（当前运行实例，捕获开启，全局代理 `127.0.0.1:7897`）：

| 链路 | 出口 IP | 结论 |
|---|---|---|
| 直连 IPv4 | 183.150.217.140 | 本机真实出口 |
| 显式经 `127.0.0.1:7897` | 155.254.105.126 | 全局代理出口 |
| 经平台 MITM `127.0.0.1:18888`（HTTP/HTTPS） | 155.254.105.126 | MITM → 全局代理，已生效 |

代码矩阵（`✔` 已覆盖；`✘` 直连）：

| 出网路径 | 位置 | 现状 |
|---|---|---|
| Agent Bash 的 HTTP(S) 工具 | `agent/worker.go:216` `proxyEnv` | ✔ 捕获开→MITM；关→本地转发器 |
| WebFetch | `agent/*.go` `WebFetchProxy` | ✔ |
| 流量捕获 MITM 上游 | `traffic/traffic.go:324` `SetUpstreamProxy` | ✔ |
| Repeater / Fuzzer / Captcha / 拦截 | `server/repeater.go:293` | ✔ 未显式指定时回落 GlobalProxy |
| 资产富化（enrich） | `server/manager.go:687` `ProxyAddr` | ✔ |
| 浏览器 MCP / 专用浏览器 | `server/manager.go:882`、`desktop/browser.go` | ✔ `--proxy-server` |
| nday runner | `server/nday_run.go:104` | ✔ |
| 自定义 HTTP 工具 | `server/customtool.go:474` | △ 仅 `use_recording_proxy` 或显式 proxy 等于全局代理时才走；否则直连 |
| **资产探活（HTTP/TCP/DNS）** | `server/asset_probe.go:32` | ✘ 独立 client，未接代理；TCP/DNS 也无代理 |
| **资产导入引擎（FOFA/Hunter/Quake/Shodan）** | `internal/assetimport/types.go:69` | ✘ 默认直连 |
| **搜索引擎 API** | `server/search_engines.go:102` | ✘ 未填 proxy 时直连 |
| **渗透工具 sidecar** | `desktop/pentest_tools.go:96` | ✘ 启动参数从不传 `--proxy`，`cfg.Proxy` 恒为空；SQLMap 面板「使用 sidecar 全局代理」实际是空开关 |
| **MCP HTTP 客户端** | `mcphttp/client.go:104` | ✘ 独立 client，未接代理 |
| **MCP stdio 子进程** | norma `mcp/stdio.go:35` | 继承进程环境；当前环境无代理变量 |
| **联网搜索（ddgs/brave/tavily）** | `agent/*.go` `WebSearchProxy` | ✘ 独立代理，空 = 直连 |
| **通知/IM 推送** | `notify/http.go:97` | ✘ 代码刻意直连 |
| **自更新** | `selfupdate/github.go:84` | ✘ 独立更新代理，空 = 直连 |
| **公网服务器 SSH / frp / JNDI SSH** | sidecar `frp.go`、`jndi.go` | ✘ 原始 TCP，无法走 HTTP 代理 |
| LLM | `llmhttp/client.go:16` | 例外，保持独立 |

## 3. 方案取舍

### 3.1 统一机制：本地转发器 + 进程环境注入（选定）

**方案 A（选定）**：应用启动即创建本地动态转发器（已有 `dynamicForwardProxy`，`server/forward_proxy.go`），把进程环境的 `HTTP_PROXY/HTTPS_PROXY/ALL_PROXY/NO_PROXY` 指向它。转发器每次连接时实时解析当前出口：

```
子进程 / DefaultTransport → 127.0.0.1:<forwarder> → {有全局代理: 全局代理; 未配置: 直连}
```

说明（实施时调整）：转发器**不**再串到 MITM。agent 的 Bash/WebFetch 在捕获开时仍由
`proxyEnv` 直接指向 MITM（带 CA）；而后台 Go client 与 sidecar 工具走转发器直连
全局代理，避免把 MITM CA 强加给它们导致 TLS 校验失败。代价是这部分流量不被录制，
与改造前一致，不构成回退。

优点：
- 一处注入覆盖所有继承环境的后代进程（Bash、MCP stdio、sidecar、AI 生成的脚本）和所有使用 `http.DefaultTransport` 的 Go client（assetimport、mcphttp、notify、deepseek search 等）。
- 运行期切换全局代理/代理池/捕获开关**不需要重启**：转发器按连接解析。
- 凭据只存在于平台进程内，子进程只看到无凭据的本地转发器地址。

代价/约束：
- 未配置全局代理时，子进程也会经过本地转发器（等价直连，多一跳本机回环）。
- 必须设置 `NO_PROXY=127.0.0.1,localhost,::1`，否则平台对本地 sidecar/MCP/RPC 的调用会被代理。
- LLM client 已在 `llmhttp` 显式 `Proxy=nil`，不受影响；旁路探测、repeater 直连分支等显式 `Proxy=nil` 的 client 也不受影响。

**方案 B（否决）**：逐个 client 注入 Proxy 函数。可控但遗漏面大，新增 client 很容易再漏；且无法覆盖子进程与 DefaultTransport。

**方案 C（否决）**：TUN/WinDivert 透明代理。能强制原始 TCP，但需管理员权限与内核驱动，工程量为周级，超出本次范围。

### 3.2 原始 TCP：原生代理 + 告警（已确认）

- 支持的用原生参数：fscan `-proxy/-socks5`（sidecar 已有）、nmap `--proxies`、ssh `-o ProxyCommand=...`、sqlmap `--proxy`、curl/wget/git 环境变量。
- 不支持的直连，但必须告警：
  - agent 系统提示注入「全局代理已启用」代码段，要求优先使用带代理参数的工具；必须直连时在结论里注明。
  - Bash 工具执行前对命令做轻量识别（ssh/scp/sftp/nc/ncat/netcat/nmap/masscan/fscan/hydra 等），命中且未带代理参数时，在工具结果前追加 `[egress-warning]` 并在活动流显示，提醒模型与操作者。
  - 不阻断（避免误伤脚本与交互式命令），符合已确认策略。

## 4. 详细设计

### 4.1 出口仲裁（server 侧）

新增/调整：

- `dynamicForwardProxy.current`：返回 `m.GlobalProxy()`（空 = 直连）。转发器按连接
  实时解析，代理池切换/保存无需重启。捕获开关不影响转发器出口：agent Bash/WebFetch
  在捕获开时由 `proxyEnv` 直接走 MITM。
- `dynamicForwardProxy.direct`：`GlobalProxy()==""` 时为直连。
- 回环目标（127.0.0.1/localhost/::1）在转发器内强制直连，作为 `NO_PROXY` 之外的第二道保险。
- 新增 `server.EgressEnv(forwardAddr string) []string`：返回 `HTTP_PROXY/HTTPS_PROXY/ALL_PROXY`（大小写各一份）、`NO_PROXY/no_proxy=127.0.0.1,localhost,::1`、`NODE_USE_ENV_PROXY=1`。
  - 注意：**不包含** `SSL_CERT_FILE` 等 CA 变量；CA 只在捕获开时由 `proxyEnv` 为 Bash/WebFetch 单独注入。
- 启动接线：`desktop.Boot`（以及容器/命令行入口 `cmd/server`，如存在）在 `NewManager` 成功后调用 `os.Setenv` 写入上述变量。放在启动层而不是 `Manager.Open`，避免测试互相污染。
- `sidecar 启动参数`：`toolServiceArgs` 增加 `--proxy <forwarder.Addr()>`。sidecar 内所有工具构造时拿到该地址；转发器保证运行期动态生效，sidecar 无需重启。
- `selfupdate`：更新代理设置非空时用设置值；为空时回落转发器地址（满足「除 LLM 外全部走全局代理」）。README 相应更新。
- `notify`：投递 Transport 改为实时读取 `HTTPS_PROXY/HTTP_PROXY`（不走 `ProxyFromEnvironment` 的进程缓存），默认跟随全局出口；SSRF 拨号守卫放行“当前配置的代理地址”，回环目标仍直连。未新增独立开关（按“除 LLM 外全部走全局代理”的产品要求）。
- `server/asset_probe.go`：
  - HTTP 探活 transport 增加 `Proxy: http.ProxyFromEnvironment`。
  - TCP 探活改为经转发器 CONNECT（新增 `dialViaForwarder(ctx, target)`，复用 `dialHTTPConnect`/socks5 dialer），未配置代理时直连。
  - DNS 探活无法经 HTTP 代理，保持系统解析；在探活结果/文档中标注 DNS 可能直连。
- `server/search_engines.go` 与 `internal/assetimport`：默认 client 已走 DefaultTransport（进程环境注入后自动代理），无需改代码；保留每请求显式 proxy 覆盖。
- `server/customtool.go`：`httpExec` 未显式配置代理时默认使用转发器（`http.ProxyFromEnvironment`），显式 proxy 优先。
- `agent/deepseek_search.go`、`mcphttp`：DefaultTransport 自动生效。
- MCP stdio：`os.Environ()` 继承，无需改 SDK；MCP 配置里显式 `Env` 优先级更高，保持。

### 4.2 防止自环与本地流量

- `NO_PROXY` 覆盖回环；转发器自身对 `127.0.0.1/localhost/::1` 直接 dial（双保险）。
- 转发器不读取进程环境代理变量（`tr.Proxy` 显式赋值或手动 CONNECT），避免自环。
- 平台内 sidecar 反代、MCP 注册、recon 同步全部走回环，不受影响。

### 4.3 实时出口 IP 展示

后端：

- 新增 `GET /api/egress/ip`（登录后可用，路由在 `server/server.go` 出口代理相关区）。
- 响应：
  ```json
  {
    "ok": true,
    "ip": "155.254.105.126",
    "route": "capture_global" | "capture_direct" | "global" | "direct",
    "route_label": "捕获开启 → 全局代理",
    "via": "http",
    "latency_ms": 320,
    "checked_at": "2026-12-11T17:40:00+08:00",
    "error": ""
  }
  ```
- 路由判定（`m.CurrentEgress()`）：
  - 捕获开：探测地址 `m.ProxyAddr()`（MITM），CA `m.ProxyCACert()`；`GlobalProxy()!= ""` → `capture_global`，否则 `capture_direct`。
  - 捕获关：`GlobalProxy()!=""` → 探测全局代理，`global`；否则直连，`direct`。
- 探测复用 `probeEgress`（`server/egress_probe.go:187`），探测地址复用 `egress_probes()`（支持自定义）。
- 服务端 3 秒缓存 + 单飞（singleflight），多个页面/多次轮询只发一次外部请求；失败也缓存 3 秒避免打爆探测服务。
- 超时 10 秒；结果中的 IP/错误经 `maskSecrets` 处理。

前端：

- 新增 `frontend/src/stores/useEgressIpStore.ts`：`{ data, loading, error, refresh() }`，10 秒轮询，`document.hidden` 时暂停，页面重新可见立即刷新。
- 新增 `frontend/src/components/egress/EgressIpChip.tsx`，挂在 `AppLayout` 顶栏右侧（主题按钮左侧）：
  - 正常：`🌐 出口 155.254.105.126 · 捕获→全局代理 · 320ms`
  - 失败：红色 `出口探测失败`，hover 显示原因
  - 点击立即刷新；`×` 关闭并写 `show_egress_ip=false`
  - 详情 popover：路由、代理地址（脱敏）、探测地址、最近检查时间
- 开关沿用 `show_egress_ip`；**默认改为开启**（`GetBool(settingShowEgressIP, true)`），设置页「全局出口代理」卡片可关闭。系统设置页现有横幅保留（直连 vs 代理对照），改为复用同一探测数据或保持现状。
- 设置保存（全局代理/捕获开关/代理池切换）后，前端主动触发一次 `refresh()`，避免等下一个轮询周期。

### 4.4 提示词与告警

- 新增代码拥有的提示段 `egressProxyBlock(proxyAddr, capture bool)`（类似 `workerTrafficBlock`），在全局代理非空时追加到 worker/planner/主 agent/chat 系统提示：
  - 说明所有 HTTP(S) 已自动走代理；
  - SSH/nc/端口扫描等原始 TCP 不读代理变量，要求优先用原生代理参数；
  - 必须直连时在结论中注明。
- Bash 命令识别：在 `agent/bashtool.go`（或 norma 工具前置钩子）实现轻量 token 扫描，命中原始 TCP 工具且命令中无 `-proxy/--proxies/-o ProxyCommand/-x/--socks5` 等参数时，在结果前追加 `[egress-warning] ...`。仅在全局代理非空时启用。

## 5. 测试计划

后端：
- `dynamicForwardProxy` 路由单测：捕获开→MITM、捕获关→全局、空→直连；回环直连。
- `EgressEnv` 单测：变量齐全、NO_PROXY 正确、不含 CA。
- `CurrentEgress` 单测：四种 route 判定、探测失败、缓存与单飞。
- sidecar 启动参数测试：包含 `--proxy <forwarder>`。
- asset probe HTTP/TCP 走转发器测试（本地假代理）。
- notify/selfupdate 默认走转发器的测试。
- 既有 proxy / egress / traffic 测试回归。

前端：
- `useEgressIpStore` 轮询、暂停、刷新测试（fake timers）。
- `EgressIpChip` 四种 route、失败态、关闭行为测试。
- `AppLayout` 挂载测试。

验收（手工）：
1. 设置全局代理（Clash 7897）→ 顶栏显示代理出口 IP；直连探测显示本机 IP，二者不同。
2. 切换代理池成员 → 顶栏 IP 在下一轮询内变化。
3. 关闭流量捕获 → 顶栏仍显示全局代理出口；Bash `curl ifconfig.me` 仍为代理 IP。
4. sidecar 目录扫描/JSFinder/SQLMap → 经代理出网（在代理端可见连接）。
5. 资产探活 HTTP/TCP → 经代理。
6. `ssh`/`nc` 直连命令触发 `[egress-warning]`，活动流可见。
7. LLM 请求不经全局代理（profile 未配代理时直连）。
8. 关闭顶栏展示 → 不再轮询。

## 6. 明确不做

- 不引入 TUN/WinDivert 透明代理（原始 TCP 不做强制拦截）。
- 不改 LLM 出网策略（LLM 例外）。
- 不代理回环地址与本地 sidecar/MCP 控制通道。
- DNS 不做强制代理；文档标注为已知限制。

## 7. 实施顺序

1. 转发器路由增强 + `EgressEnv` + 启动注入（核心，先让子进程与 DefaultTransport 生效）。
2. sidecar `--proxy`、selfupdate/notify/asset probe/custom tool 接线。
3. 出口 IP 后端接口（缓存/单飞）+ 前端顶栏 chip + 设置联动。
4. 提示词代理段 + Bash 告警。
5. 测试与手工验收。

## 8. 开放问题（实施中确认）

- `show_egress_ip` 默认开启是否可接受（可一键关闭）。
- 通知默认走全局代理（`notify_direct=false`）是否可接受；如通知目标在内网且依赖直连，可在通知设置里打开「直连」。
