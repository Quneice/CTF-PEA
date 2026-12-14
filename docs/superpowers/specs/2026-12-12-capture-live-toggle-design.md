# 流量捕获实时开关（高并发探测旁路）设计

日期：2026-12-12
状态：已实施（2026-12-12）

## 1. 背景与问题

任务执行中 agent 通过 Bash 拉起高并发探测脚本（如 `probe_all.py`，60 并发、10,245 个 origin），全部流量经内置捕获 MITM `127.0.0.1:18888`。MITM 在上游/并发压力下整片返回 502/000，探测结果不可采信。

现状开关（设置 → 流量捕获，`traffic_capture`）有三个盲点：

1. **只对之后启动的 run 生效**：worker 的 `BashEnv` 在 run 开始时按当时的 `ProxyAddr()` 固定；正在跑的 run 及其已拉起的脚本仍拿着指向 MITM 的 `HTTP_PROXY` 和 CA 变量，开关切了也绕不开。
2. **启动浏览器会自动开启并持久化捕获**（`app.go:95` `BrowserLaunch` → `SetTrafficEnabled(true)`），之后状态不可见，容易一直处于抓包态。
3. **没有运行中的可视化状态**：顶栏只有出口 IP，没有“是否在抓包”的常驻指示。

目标：提供一个顶栏常驻的实时开关。关闭后，agent 的 HTTP(S) 出网**立即**绕过 MITM（走全局代理或直连），包括正在运行的脚本和后台任务；重新打开后恢复录制。HTTPS 在两种状态下都必须可用。

## 2. 目标 / 非目标 / 反目标

### 目标

1. 顶栏常驻“抓包”开关，状态一眼可见，一键切换并持久化（复用 `traffic_capture`，不新增配置键）。
2. 开关对 agent 的 Bash 出网逐连接实时生效：前台、后台、Windows/Linux/macOS、运行中的脚本都覆盖。
3. 抓包开/关两种状态下，HTTPS 都能通过证书校验——包括脚本运行中途切换。
4. 抓包开启时行为与现在一致：流量照录，`traffic_*` 工具、拦截、重放不受影响。
5. 关闭时 agent 探测不再经过 MITM，避免把高并发压力打到 18888。

### 非目标

- 不改 `BrowserLaunch` 自动开启捕获的行为（改为“状态可见 + 一键关闭”）；专用浏览器仍指向 MITM。
- 不把 WebFetch 纳入实时切换（它仍按 run 开始时的捕获状态取代理；低并发，非本次事故路径）。
- 不对 SSH/nc/端口扫描等原始 TCP 做强制代理。
- 不改 MITM 的上游语义：捕获开时仍是 MITM → 全局代理/直连。
- 不做“失败自动降级”（会漏录证据且行为不可解释）。

### 反目标

- 关闭开关时不能返回错误或让探测失败；必须是等价直连/全局代理。
- 不能把回环地址（sidecar/MCP/RPC）送进代理。
- 不能悄悄改变默认值：`traffic_capture` 仍默认关，浏览器启动的自动开启保持现状但可见。

## 3. 方案取舍

### A. 捕获感知转发器（选定）

新增一个**只给 agent Bash 用**的本地动态转发器 `captureForwardProxy`，地址固定。Bash 环境始终指向它，它按每条新连接读取当前捕获状态分流：

```
agent Bash 子进程
  HTTP(S)_PROXY/ALL_PROXY → captureForward（固定 127.0.0.1:<port>）
      捕获开 → MITM 127.0.0.1:18888 → 全局代理/直连   （录制）
      捕获关 → 全局代理/直连                          （旁路，无录制）
```

因为地址不变、逐连接解析，切换开关对**运行时脚本的下一次连接**立即生效，不需要重建 run 或重启脚本。转发器复用现有 `dynamicForwardProxy`（`server/forward_proxy.go`）的 CONNECT/HTTP/socks5/回环直连逻辑。

代价：代理链多一跳（本机回环，开销可忽略）；需要处理“一次静态环境变量同时兼容两种证书信任”的问题（见 4.2）。

### B. 逐命令剥环境变量（否决）

Bash 工具执行前按当前开关剥离 MITM 代理/CA 变量。改动小，但只覆盖 Windows 前台新命令；运行中的脚本、后台任务、非 Windows 路径都拿旧环境，正好漏掉本次事故场景。

### C. 只加顶栏开关（否决）

沿用现有设置开关和 agent 重建机制，只把开关摆到顶栏。解决不了运行中的探测，用户仍需重启任务。

## 4. 详细设计

### 4.1 捕获感知转发器（server 侧）

`Manager.Open` 在创建主转发器之后，再创建一个 `captureForwardProxy`：

- `current()`：
  - `m.traffic != nil && m.TrafficEnabled()` → `m.traffic.ProxyAddr()`（MITM）
  - 否则 → `strings.TrimSpace(m.GlobalProxy())`（空 = 直连）
- `direct()`：`GlobalProxy() == ""`（只在 `current()` 为空时被转发器使用）
- 回环目标由转发器现有逻辑强制直连。
- `Manager.Close` 同步关闭该监听。

新增两个 Manager 方法：

- `AgentBashProxyAddr() string`：captureForward 地址；转发器创建失败时回落 `ProxyAddr()`。
- `AgentBashCA() string`：agent CA bundle 路径（见 4.2）；bundle 不可用时回落 `ProxyCACert()`。

现有 `ProxyAddr()` / `ProxyCACert()` 的语义**不变**，其他出网链路（资产探活、富化、sidecar、WebFetch、浏览器 MCP）不受影响。

开关 API 复用现有 `PUT /api/settings {"traffic_capture": bool}`：持久化 + `SetTrafficEnabled` + 重建 agent。转发器逐连接读取，因此重建不是实时性的前提；重建只保证之后的 run 拿到正确的工具/提示词。

### 4.2 静态环境变量下的双证书信任：agent CA bundle

Bash 子进程的环境在 run/命令启动时固定，但抓包状态可能中途切换：

- 抓包开：脚本与 MITM 握手，必须信任 MITM CA。
- 抓包关：脚本与真实目标握手，必须信任公共根证书。

只注入 MITM CA 会让关闭后的直连 HTTPS 校验失败；只注入公共根会让抓包开启时 MITM 重签的证书校验失败。因此启动时构建一个**合并 CA bundle**：

```
<dataDir>/traffic/_ca/agent-ca-bundle.pem
  = 系统根证书 bundle（Windows 取 Git for Windows 的 ca-bundle.crt；
                        Unix 取 /etc/ssl/certs/ca-certificates.crt 等常见路径）
  + MITM CA（traffic/_ca/mitmproxy-ca-cert.pem）
```

- 在 `Manager.Open` 中、`traffic.Open` 之后构建（`NewProxy` 同步生成 MITM CA，文件已存在）。
- 原子写入（临时文件 + rename）；bundle 不含任何私钥。
- Bash 环境里的 `SSL_CERT_FILE` / `CURL_CA_BUNDLE` / `REQUESTS_CA_BUNDLE` / `GIT_SSL_CAINFO` / `NODE_EXTRA_CA_CERTS` 统一指向该 bundle。
- 找不到系统根 bundle 时：bundle 构建失败，回落现有行为（抓包开 → MITM CA；关 → 无 CA 变量）。此降级下运行中切换抓包可能使 HTTPS 失败，日志告警一次，文档标注为已知限制。
- 初始实现放在新包 `internal/cabundle`（纯文件操作，便于单测）。

### 4.3 agent 侧接线

`agent` 包的 Worker / Planner / ChatAgent / MainAgent 各自新增：

- 字段 `bashProxyAddr string`、`bashCACert string`、`bashProxySet bool`
- 方法 `SetBashProxy(addr, ca string)`

`Run` 组装 Bash 环境时：

```go
bashAddr, bashCA := proxyAddr, <现有 caCert>
if w.bashProxySet { bashAddr, bashCA = w.bashProxyAddr, w.bashCACert }
BashEnv: proxyEnv(bashAddr, bashCA)   // 第二参语义从“MITM CA”变为“CA bundle”
```

- `proxyEnv` 的函数签名不变，仅注释与测试更新（第二参现在是合并 bundle）。
- WebFetch 的 `WebFetchProxy` / `WebFetchCACert`，以及 `workerSystem` 中 `caCert != ""` 的流量工具提示门控，继续使用原来的 `proxyAddr` / `proxyCACert`，语义不变。
- 未调用 `SetBashProxy` 的构造路径（测试、其它入口）回落到现有字段，行为不变。

接线点：

- `server/task_llm.go`：`buildTaskWorker`、planner、mainagent 增加 `SetBashProxy(s.m.AgentBashProxyAddr(), s.m.AgentBashCA())`。
- `server/server.go`：chat agent 同样接线。
- 其余 `NewWorker`/`NewPlanner`/`NewMainAgent`/`NewChatAgent` 调用点逐一核对（实现时 grep 确认）。

### 4.4 前端：顶栏抓包开关

新增 `frontend/src/components/capture/CaptureChip.tsx`，挂在 `AppLayout` 顶栏 `EgressIpChip` 左侧：

- 状态来自 `useSystemSettingsStore`（顶栏已有加载逻辑可复用）。
- 开启：琥珀/红色 chip，录制图标 + “抓包 开”；tooltip：“agent 的 HTTP(S) 流量经内置 MITM 录制；高并发探测建议关闭”。
- 关闭：灰色 chip，图标 + “抓包 关”；tooltip：“agent 的 HTTP(S) 流量直连或走全局代理，不经过 MITM；点击开启录制”。
- 点击 → `save({ trafficCapture: !on })`；保存中禁用；成功 toast “已开启流量捕获” / “已关闭流量捕获（agent 出网不再经过 MITM）”。
- 失败 → toast 显示 store error，状态回读（`save` 失败不会改 store 的 settings）。
- `EgressIpChip` 已有 `settings.trafficCapture` 变化即刷新出口 IP 的逻辑，无需改动。
- 桌面端「启动浏览器」会自动开启捕获：`InterceptControlBar` 在 launch 成功后同步本地徽标与 settings store，顶栏立即显示“抓包 开”，不再出现后端已抓包、前端仍显示关闭的状态错位。
- 不新增“隐藏该开关”的设置：这是常驻安全状态指示。

### 4.5 行为语义表

| 捕获开关 | agent Bash 出网路径 | 是否录制 | 之后 run 的流量工具 | 专用浏览器 |
|---|---|---|---|---|
| 开 | captureForward → MITM → 全局代理/直连 | 是 | 有 | 仍经 MITM 录制（独立于 agent） |
| 关 | captureForward → 全局代理/直连 | 否 | 无 | 仍经 MITM 录制（启动浏览器时自动开启捕获的现状） |

### 4.6 失败模式与回落

| 场景 | 行为 |
|---|---|
| `traffic` 初始化失败（`m.traffic == nil`） | captureForward 直连/走全局代理；无 MITM 可绕 |
| captureForward 创建失败 | `AgentBashProxyAddr()` 回落 `ProxyAddr()`，等价现有行为 |
| 系统根 bundle 找不到 | 只用 MITM CA（抓包开）或不注入（关）；日志告警一次 |
| 全局代理是 socks5 | 转发器现有 socks5 dialer 处理 |
| 目标是回环 | 强制直连，不经上游 |
| 运行中切换开关 | 下一次新连接按新状态分流；已建立的连接保持原路径 |

## 5. 测试计划

后端：

- `server/capture_forwarder_test.go`：假 MITM/假上游各监听一个端口，捕获“开/关”切换时 CONNECT 与明文 HTTP 分别落在正确的上游；回环直连；`current` 为空时直连。
- `internal/cabundle` 单测：系统 bundle + MITM CA 合并内容完整；系统 bundle 缺失时返回错误；原子写入。
- `agent/proxyenv_test.go`：bundle 路径注入到全部 CA 变量；空值不注入；proxy 变量齐全。
- Worker/Planner/Chat/MainAgent 的 BashEnv 测试：`SetBashProxy` 后使用新地址与 bundle；未设置时回落旧行为。
- Manager 测试：`AgentBashProxyAddr`/`AgentBashCA` 取值与回落；`Close` 关闭新监听。
- 回归：现有 proxy / traffic / egress 测试。

前端：

- `CaptureChip` 测试：开/关渲染、点击 PUT body、成功/失败 toast、保存中禁用。
- 拦截页启动浏览器测试：launch 成功后 settings store 的 `trafficCapture` 同步为 true。
- `AppLayout` 挂载测试包含该 chip。

手工验收（核心是复现事故场景）：

1. 启动应用 → 启动专用浏览器，确认顶栏显示“抓包 开”。
2. 让 agent 用 Bash 跑一个 60 并发的 HTTP+HTTPS 探测脚本，确认流量进入“流量”页，且无 502/000。
3. 不中断脚本，点顶栏关闭抓包：新连接不再出现在流量页，探测继续成功；`GET /api/egress/ip` 路由从 `capture_*` 变为 `global`/`direct`。
4. 重新打开抓包：新连接恢复录制。
5. 关闭抓包后重启一个 run，确认 agent 没有 `traffic_*` 工具、提示词无捕获段，Bash `curl https://...` 正常校验证书。
6. 代理池切换/全局代理变更后，开关行为不变。

## 6. 文件清单（预估）

- `server/manager.go`：captureForward 创建/关闭、`AgentBashProxyAddr`、`AgentBashCA`、启动时构建 bundle
- `internal/cabundle/cabundle.go`（新增）：系统根定位、合并、原子写
- `agent/worker.go`、`agent/planner.go`、`agent/chat.go`、`agent/mainagent.go`：`SetBashProxy` 与 BashEnv 选择
- `server/task_llm.go`、`server/server.go`：接线
- `frontend/src/components/capture/CaptureChip.tsx`（新增）、`frontend/src/layouts/AppLayout.tsx`
- 对应测试文件

## 7. 风险与回滚

- **TLS 链风险**：Bash 从“直连 MITM”变为“转发器 → MITM”，多一跳 CONNECT；单测覆盖 CONNECT/明文/回环，手工验收覆盖 HTTPS。
- **CA bundle 兼容性**：合并 bundle 替代单一 MITM CA；对抓包开启场景是超集，对关闭场景恢复公共根。找不到系统 bundle 时回落旧行为并告警。
- **额外回环开销**：每条连接一次本机转发，相对目标网络可忽略。
- **回滚**：移除 `SetBashProxy` 接线即可恢复旧的“直连 MITM”行为；`traffic_capture` 设置与数据库无迁移。

## 8. 已确认的决策 / 开放问题

已确认：

- 开关粒度：全局实时开关（用户选择）。
- 实现方案：捕获感知转发器（用户选择）。
- `BrowserLaunch` 继续自动开启捕获，但由顶栏 chip 显式展示，不再“静默”。

开放问题：无。
