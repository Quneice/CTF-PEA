# TUN 透明代理（托管 mihomo）设计

- 日期：2026-12-15
- 状态：待审批
- 范围：Windows 桌面端（Wails）；Linux/Docker 仅保留接口边界

## 1. 背景与目标

当前项目的出口治理是**应用层显式 HTTP(S) 代理**：启动时把 `HTTP_PROXY/HTTPS_PROXY/ALL_PROXY`
指向本地 `dynamicForwardProxy`，并逐个给 sidecar 工具、WebFetch、Bash 等接线。
它无法覆盖：

- 原始 TCP/UDP 工具（`ssh`/`nc`/`nmap`/`fscan` 端口扫描、`service-conn`、`ftp-brute`、JNDI/FRP SSH 等）；
- DNS 查询（域名枚举与系统解析直接 UDP/TCP 53）；
- 任何不读取代理环境变量的子进程或代理失败后的回退路径（如 WebFetch 的直连重试）。

本次引入 **TUN 透明代理**：开启后由 mihomo 的 TUN 接管整机 TCP/UDP/DNS，
除本机回环、本地控制通道和显式例外（LLM）外，**所有出网流量强制经当前全局代理/代理池**；
上游不可用或协议无法承载时**默认阻断，绝不静默直连**。

## 2. 目标 / 非目标

### 目标

1. 托管 mihomo 进程的 TUN 模式（`auto-route` + `strict-route`），开启时接管整机 IPv4/IPv6 默认路由与 DNS。
2. mihomo 使用**原生代理节点**承载上游：把代理池条目（及 legacy 全局代理）映射为 mihomo
   `proxies`，用 `proxy-groups: CTFP-PROXY (select)` 承载 active 选择；TUN 规则
   `MATCH,CTFP-PROXY`。mihomo 自身出网通过 `auto-detect-interface` 绑定物理网卡，不会再进 TUN。
3. 开启前置条件：已配置全局代理（代理池 active 非空）；未配置时拒绝开启并给出可读错误。
4. **Fail-closed**：TUN 开启期间，任何让 `GlobalProxy()` 变空的路径都被拒绝（见 4.6），
   转发器也返回 `502 + X-CTFP-Egress-Error: proxy_unavailable`；不允许降级直连。
5. **防环**：平台自身发起的代理拨号（转发器、MITM 上游、代理池健康/出口探测）在 TUN 下
   通过 DIRECT 例外直达代理端点，不会回环（见 4.4）。
6. **DNS 不泄漏**：采用 mihomo `dns-mode: native`（把 TUN 网卡设为系统 DNS，Windows 需
   `strict-route`）而不是全局 `dns-hijack`；系统 DNS 进入 mihomo DNS，经规则走 DoH/DoT 上游。
   DNS 解析用 `redir-host`，让工具拿到真实 IP。任意程序直接发往外部 :53 的原始 UDP
   DNS（除本地代理进程豁免外）按 `NETWORK,UDP,REJECT` 阻断，不泄漏。
7. **LLM 例外**（已确认）：LLM 保持现有策略——profile 未配代理则直连、配了则走该代理；
   LLM 的 base URL 主机与 LLM 代理端点/进程加入 mihomo DIRECT 例外。**除 LLM 外**的其他
   独立代理配置（`web_search_proxy`、更新代理、搜索引擎表单 proxy、自定义工具显式 proxy）
   在 TUN 开启时**忽略并按统一出口（本地转发器 → 当前全局代理/代理池）处理**。
8. 非 DNS 的 UDP 在 v1 直接 REJECT（现有全局代理可能为纯 HTTP 代理，不能承载 UDP）。
9. Windows 提权采用**按需 UAC 启动独立 helper**：主程序保持普通权限；helper（同一 exe 的
   `--tun-helper` 模式）托管 mihomo、维护 TUN 生命周期并在退出/失联时清理。
10. helper 必须先**确认 TUN 已真正建立**（网卡存在 + 默认路由指向 TUN）才置 `active`。
11. 启动时**主动清理残留 helper/TUN 状态**，避免上次强杀后的孤儿进程与新实例状态冲突。
12. 前端设置页提供 TUN 卡片：开关、状态、诊断、错误信息与一键关闭；二进制供应链遵循
    “不隐式联网下载”，按路径解析顺序探测并给出可读错误。

### 非目标（v1 不做）

- Linux/macOS/Docker 的 TUN 实现（接口抽象好，非 Windows 平台返回 `unsupported_platform`）。
- TUN 流量进入现有 MITM 录制（已确认：只强制出口，不重签证书；现有捕获路径不变）。
- 非 DNS 的 UDP 代理转发（需要 SOCKS5 UDP 转发能力，后续版本再做）。
- 按进程/网段选择性接管整机流量（已确认：整机接管；仅对本地上游代理进程与 LLM 例外/控制
  通道做 DIRECT 豁免）。
- 自动下载或自动更新 mihomo / wintun.dll。
- 启动时自动恢复 TUN（避免无预期 UAC 弹窗与整机断网；重启后默认关闭）。
- 内核级 kill switch（WFP/Windows 防火墙兜底）。**已知限制**：mihomo 或 helper 崩溃退出时，
  TUN 网卡消失、Windows 可能恢复原默认路由导致短暂直连；helper 会尽力看门狗重启 mihomo，
  主程序轮询状态并显式报错，但不保证崩溃瞬间 100% 阻断。需要严格 kill switch 时应另行引入
  WFP/防火墙方案。

### 反目标

- 绝不为了“能用”而静默降级直连（包括上游故障、DNS 失败、mihomo 启动失败）。
- 不让主程序整体以管理员身份运行。
- 不把上游凭据写进日志或状态接口；mihomo 配置中的凭据文件必须 0600 且不进状态/日志。
- 不破坏现有 `HTTP_PROXY` 注入体系、代理池、出口 IP 探测与既有测试。

## 3. 方案取舍

### 3.1 已选：托管 mihomo TUN（方案 A）

应用生成 mihomo 配置并以受管子进程运行，mihomo TUN 通过 `auto-route` 接管整机路由。
理由：mihomo 的 TUN/NAT/DNS 劫持/UDP 处理是成熟实现；跨平台配置同源；与仓库 Phase 3
“mihomo IP 代理池/看门狗”规划天然兼容；Go 侧只需做配置生成、进程生命周期、提权与 UI。

代价：引入外部二进制（体积/杀软误报）、需要管理员权限与 `wintun.dll`、需要处理提权 helper
与异常清理。

### 3.2 否决：Go 进程内自研 TUN（方案 B）

Wintun/tun + gvisor netstack 自己实现 L3→TCP/UDP、DNS 劫持、NAT 与路由回滚。不引入外部
二进制，但工作量周级、Windows 驱动/路由/NAT 风险高，且各平台都要单独维护。不选。

### 3.3 否决：仅系统代理/工具包装（方案 C）

proxychains/ProxyCommand 包装或文档指导手动开系统 TUN，无法覆盖任意子进程与原始 socket，
达不到“所有流量强制走代理”的目标。不选。

### 3.4 其它已确认决策

| 决策点 | 结论 |
|---|---|
| 运行环境 | Windows 桌面优先；Linux/Docker 只留接口边界 |
| 与 MITM 录制的关系 | 只强制出口，不进 MITM |
| 失败策略 | 缺省阻断（fail-closed），用户不能在不关闭 TUN 的情况下切直连 |
| 接管范围 | 整机 TCP/UDP/DNS（含 RFC1918/公网；仅回环、控制通道、代理端点、LLM 例外直连） |
| 提权方式 | 按需 UAC 启动独立 helper（同一 exe `--tun-helper`），主程序普通权限 |
| LLM/独立代理 | 保留 LLM 例外；其他独立代理配置在 TUN 开启时忽略，强制统一出口 |

## 4. 架构设计

### 4.1 组件与文件布局

- `internal/tunproxy/`（新包，纯逻辑、可单测）
  - `config.go`：生成 mihomo `config.yaml`（确定性输出、0600 落盘）；配置断言纯函数。
  - `nodes.go`：把代理池条目/legacy GlobalProxy（http/https/socks5）映射为 mihomo proxy 节点，
    生成 select 组与节点名映射（按 entry ID 稳定命名）。
  - `exemptions.go`：DIRECT 例外计算——代理端点（远端域名/IP）、本地上游代理进程（端口→进程）、
    LLM base URL 主机与 LLM 代理端点/进程；生成对应的 rules / nameserver-policy 条目。
  - `discovery.go`：mihomo 与 `wintun.dll` 路径解析、版本探测、可读错误分类。
  - `types.go`：状态机与 API DTO（`disabled|enabling|active|error|unsupported`）。
  - `helper.go` / `helper_client.go`：helper 控制协议（回环 HTTP + Bearer token）、状态文件读写。
  - `winproc.go`（windows build tag）：按本地端口查监听 PID 与进程路径（GetExtendedTcpTable /
    QueryFullProcessImageName），供本地代理进程豁免与测试注入。
  - `winroute.go`（windows build tag）：TUN 适配器与默认路由核验（见 4.5）。
  - `launch_windows.go` / `launch_other.go`：UAC（ShellExecuteExW `runas`）启动与平台桩。
- `desktop/tun_helper.go`（Windows 为主）：
  - 同一 exe 的 `--tun-helper` 入口（`main.go` 在 Wails 启动前分发），不启动 GUI。
  - 启动 mihomo 子进程（隐藏窗口、`-d <dir> -f <config>`），等待 external-controller `/version` 就绪，
    再核验 TUN 网卡与默认路由后才上报 `active`。
  - 本机回环控制服务（127.0.0.1:0 + 随机 token）：`/status`、`/sync`（更新节点/例外配置并重载）、
    `/select`（切换 active 节点）、`/shutdown`。
  - 看门狗：监控 mihomo 退出（指数退避重启，最多 3 次）、监控父进程句柄（父进程退出即清理退出，
    避免 PID 复用误判）。
  - 退出清理：停止 mihomo、删除状态/临时文件；日志写 `DataDir/tun/helper.log`，mihomo 日志写
    `DataDir/tun/mihomo.log`（限制大小）。
- `server/tun.go`：
  - `Manager` 上的 TUN 状态与启停方法；绑定 `GlobalProxy()`/代理池快照/LLM 配置生成配置。
  - 转发器 fail-closed 开关：`requireProxy` 在 TUN 期望开启（`enabling/active/error` 且未显式
    disable）期间为 true，`direct()` 变为 `GlobalProxy()=="" && !requireProxy`。
  - 统一门禁：所有会让 `GlobalProxy()` 变空的入口返回 409（见 4.6）；`POST /api/egress/direct`
    同样拒绝。
  - 代理池/LLM 配置变更钩子：active 切换→`/select`；池成员/URL 或 LLM 配置变更→重新生成 config
    并 `/sync` 重载（仅 TUN 非 disabled 时）。
  - 非 LLM 独立代理在 TUN 开启时被忽略并回落统一出口（见 4.7）。
  - HTTP handlers：`GET /api/tun/status`、`POST /api/tun/enable`、`POST /api/tun/disable`、
    `PUT /api/tun/settings`。
- `desktop/boot.go`：把 `Manager` 的 TUN 清理接入 `BootHandle.Stop`；启动时触发残留清理
  （`Manager.initTun`）。`main.go` 增加 `--tun-helper` 参数分发。
- `server/asset_probe.go`、sidecar `subdomain_dns.go`：TUN 开启时把平台自有 DNS 探测/枚举
  指向 mihomo 的本地 DNS listener（见 4.4 DNS 部分）。
- 前端：`frontend/src/components/settings/TunCard.tsx` + store/API；挂到系统设置页（与
  `ProxyPoolCard` 同级）；开启前确认提示整机接管 + 管理员授权。

### 4.2 路由与数据流

```
系统任意进程（含 Bash/sidecar/原始 TCP/DNS）
        │  TUN auto-route + strict-route 接管整机 IPv4/IPv6 默认路由
        ▼
    mihomo TUN（stack: system，失败可回退 gvisor）
        ├── 系统 DNS（dns-mode: native → TUN 网卡作为系统 DNS）
        │       → mihomo DNS（redir-host，respect-rules 经 PROXY → DoH/DoT）
        ├── PROCESS-NAME/PATH(本地上游代理进程) → DIRECT
        ├── 远端代理端点 / LLM 例外主机 → DIRECT（DOMAIN + IP-CIDR，no-resolve）
        ├── 非 DNS UDP → REJECT
        └── MATCH → CTFP-PROXY（select 组）
                         └── 当前 active 条目（http/https/socks5 节点）
                                  │ mihomo 出网绑定物理网卡（auto-detect-interface）
                                  ▼
                             远端代理服务器 → 目标
```

平台自身（主程序）的既有流量路径（不变）：
`Go client / Bash / sidecar → 本地动态转发器（127.0.0.1，回环不进 TUN）→ 当前 GlobalProxy`。
当 GlobalProxy 是远端地址时，转发器到代理端点的连接会被 TUN 捕获，命中该端点的 DIRECT 例外
由 mihomo 直送代理（不再回环）；当 GlobalProxy 是本地回环代理（如 127.0.0.1:7897）时，
该连接是回环不进 TUN，而其代理进程自身的出网由 `PROCESS-NAME/PATH → DIRECT` 豁免。

关键点：

- TUN 目标流量直接由 mihomo 原生节点出网（单跳，不经转发器中转）。
- 回环地址（127.0.0.0/8、::1、localhost）不进 TUN。
- TUN 开启期间禁止 `GlobalProxy()` 变为空（4.6）；代理池全部不健康时现有任务暂停逻辑照常
  触发，TUN 流量无可用节点即连接失败（fail-closed）。
- 捕获（MITM）不在 TUN 路径上：开启捕获时，仅现有走 `ProxyAddr()` 的 agent 路径进 MITM，
  TUN 接管的其他流量直接经代理池节点，不受影响。

### 4.3 mihomo 配置要点

配置由 `internal/tunproxy/config.go` 渲染（字段名以实现阶段锁定的 mihomo 版本校准）：

- 顶层：`mode: rule`、`find-process-mode: always`（Windows 进程规则必须开启）、`ipv6: true`、
  `allow-lan: false`；不启用 `port/socks-port/mixed-port`。
- TUN：`enable: true`、`stack: system`（文档推荐 Windows 桌面吞吐；失败/兼容问题可配置回退
  `gvisor`）、`auto-route: true`、`auto-detect-interface: true`、`strict-route: true`、
  `dns-mode: native`（Windows 上 `hijack` 需要 strict-route，且 hijack 会绕过规则劫持本地代理
  进程的 DNS；本设计用 native + 规则处理）、`mtu: 1500`（可调）。
- 控制：`external-controller: 127.0.0.1:<ephemeral>` + 随机 `secret`（仅 helper 使用，状态接口
  与日志不输出 secret）。
- 代理节点（`proxies`）：遍历代理池 entries（含 legacy global），按 `ValidateProxyURL` 的
  `http/https/socks5` 映射：
  - `http://u:p@h:p` → `{type: http, server, port, username?, password?}`
  - `https://...` → 同上加 `tls: true`
  - `socks5://...` → `{type: socks5, server, port, username?, password?}`
  节点名稳定映射（如 `ctfp-<entryID>`）；`proxy-groups: CTFP-PROXY (type: select)` 包含全部节点，
  默认选中当前 active 条目。凭据只存在于 0600 配置文件。
- 规则顺序（first-match）：
  1. 回环双保险：`IP-CIDR,127.0.0.0/8,DIRECT,no-resolve`、`IP-CIDR6,::1/128,DIRECT,no-resolve`；
  2. 本地上游代理进程：`PROCESS-NAME,<exe>,DIRECT` / `PROCESS-PATH,<path>,DIRECT`（所有引用了
     本地回环端点的代理进程，含未激活的池条目与 LLM 本地代理，见 4.4）；
  3. 远端代理端点：`DOMAIN,<host>,DIRECT`（host 非 IP 时）+ `IP-CIDR/IP-CIDR6,<解析地址>,DIRECT,no-resolve`；
  4. LLM 例外：LLM base URL 主机与 LLM 远端代理端点 → `DIRECT`（见 4.5）；
  5. `NETWORK,UDP,REJECT`（非 DNS 的 UDP；系统 DNS 已被 `dns-mode: native` 引到 mihomo，
     不走规则）；
  6. `MATCH,CTFP-PROXY`（IPv4/IPv6、公网/内网都走代理，不做 RFC1918 DIRECT 例外）。
- DNS（`dns:`）：
  - `enable: true`、`listen: 127.0.0.1:<ephemeral>`（供平台自有 DNS 工具体用）、
    `enhanced-mode: redir-host`、`respect-rules: true`；
  - `nameserver` / `proxy-server-nameserver` 使用经代理可达的 DoH/DoT 上游（IP 形式或证书含
    IP SAN，如 `https://223.5.5.5/dns-query`、`https://1.1.1.1/dns-query`，实现阶段校验），
    不产生直连引导解析；
  - `nameserver-policy`：所有远端代理端点主机、LLM 例外主机映射到**直连 DNS 上游**
    （避免“解析代理域名 → 经代理 → 需代理域名”的死循环，也不泄漏目标域名）；其余域名仍经
    `respect-rules` 走代理 DNS。
  - DNS 失败即解析失败，不回落直连。
- IPv6：`ipv6: true`，TUN 覆盖 IPv6 默认路由；上游节点不支持 IPv6 目标时连接失败（fail-closed）。

### 4.4 防环与本地代理进程豁免（关键）

TUN 整机接管控会捕获本机所有非回环连接，因此必须处理两类自环来源：

1. **平台自己到代理端点的连接**（转发器 `dialHTTPConnect`/SOCKS5、MITM `SetUpstreamProxy`、
   代理池健康检查与出口探测）：
   - 远端代理：在 config 生成时解析每个端点主机的地址并写入 `DOMAIN` + `IP-CIDR` DIRECT 规则，
     同时把这些主机写入 `nameserver-policy` 直连解析。捕获到的连接命中 DIRECT，由 mihomo 经
     物理网卡直送代理；`redir-host` 下 mihomo 依据 DNS 映射匹配 `DOMAIN` 规则（地址变化也能
     命中），并在配置生成/重载时刷新 IP 快照。
   - 本地回环代理（`127.0.0.1:<port>` 等）：平台到它是回环、不进 TUN；真正会进 TUN 的是该
     代理**进程自身**的出网（到远端节点/上游）。启用与 `/sync` 时，helper 以提权身份按端口查
     `GetExtendedTcpTable` 找到监听 PID → `QueryFullProcessImageName` 得到进程名/路径，写入
     `PROCESS-NAME`/`PROCESS-PATH → DIRECT` 规则（所有池条目中的本地端点 + LLM 本地代理）。
     规则命中后该进程的 TCP 与 UDP（含它自己的 DNS 查询）直连，不再回 TUN。
   - 若本地端口找不到对应进程（权限/内核代理/端口竞态），**拒绝开启或重载失败**并返回
     `local_proxy_process_unresolved`，不猜测、不放行。
2. **mihomo 自身**：`auto-detect-interface: true` 使其出网套接字绑定物理网卡，不被 TUN
   二次捕获；`auto-route` 与 `strict-route` 的组合在真机验收中验证（见 5.2）。

`dns-mode` 选择说明：不使用 `hijack`（其拦截发生在规则之前，无法用 PROCESS 规则豁免本地
代理进程的自身查询，会形成 “解析节点域名 → 经代理 → 需要节点解析” 的递归）。使用
`native` + 规则：
- 系统解析器查询发往 TUN 网卡 DNS → mihomo DNS 模块 → DoH/DoT 经代理；
- 本地代理进程直接发往外部 :53 的 UDP 查询命中 PROCESS DIRECT，不会泄漏目标域名；
- 其他进程硬编码公共解析器的原始 UDP :53 被 `NETWORK,UDP,REJECT` 阻断（fail-closed）。
- 平台自有 DNS 功能（`server/asset_probe.go` 的 DNS 探测、sidecar `subdomain_dns.go` 的 UDP/TCP
  53 枚举）在 TUN 开启时改为请求 mihomo 本地 DNS listener（`127.0.0.1:<port>`，地址由
  `DataDir/tun/helper-state.json` 发布，sidecar 通过 tools 数据目录同步读取；未开启 TUN 时
  走原逻辑），解析结果仍经代理 DoH，且不泄漏。
- 应用自带 DoH/DoT（TCP 443/853）作为普通 TCP 进入 TUN → `MATCH,CTFP-PROXY`，安全经代理。

### 4.5 LLM 例外与非 LLM 独立代理

- **LLM 例外（保留）**：配置生成时从持久化 LLM 配置（各 profile、active/pool、JEV 客户端等）收集
  base URL 主机与配置的 LLM 代理端点；remote LLM 代理端点写 DIRECT/nameserver-policy，本地
  LLM 代理进程写 PROCESS DIRECT；LLM 无代理直连时 base URL 主机写 DIRECT + nameserver-policy
  直连 DNS。LLM 配置在 `applyLLM` 变更时若 TUN 非 disabled，重新生成 config 并 `/sync`。
  例外范围 = 配置的 base URL 主机（及 LLM 代理端点/进程）；其重定向到其他主机的流量不保证
  例外，会被 TUN 代理。UI 文案明确“LLM 流量按现有配置直连/专用代理”。
- **其他独立代理配置（TUN 开启时忽略）**：`web_search_proxy`（`WebSearchOpts`）、自更新独立
  代理（`selfupdate.NewClient`）、搜索引擎/资产导入请求体里的显式 proxy、自定义 HTTP 工具的
  `spec.Proxy`——TUN 非 disabled 时一律回落统一出口（本地转发器 → 当前全局代理/代理池），
  并在响应/日志中不提示为错误；关闭 TUN 后恢复原配置行为。

### 4.6 代理池同步与“不得清空上游”门禁

- 代理池状态 → mihomo：
  - active 条目切换（手动激活、健康失败切换、定时轮换，即 `applyActiveProxyLockedWithHealth`
    成功路径）：TUN 非 disabled 时调用 helper `/select` → mihomo controller 把 `CTFP-PROXY`
    选到对应节点；不重载配置、不重建 TUN。
  - 池成员/URL 变更（导入、编辑、删除、legacy global 变更）或 LLM 配置变更：重新生成完整
    config → `/sync` 写入并让 mihomo 重载配置，再 `/select` active；重载失败置 TUN `error`
    并记录 `mihomo_reload_failed`。
- **禁止清空上游**：TUN 处于 `enabling/active/error`（未显式 disable）时，所有会把
  `GlobalProxy()` 置空的路径统一拒绝：
  - `POST /api/egress/direct`；
  - settings 保存 `global_proxy=""`；
  - 删除/禁用代理池最后一个可用成员、导入空池、把 active 条目 URL 清空。
  在 `applyActiveProxyLockedWithHealth` / `SetGlobalProxy` 这一层集中拦截，返回错误
  `tun_active_requires_proxy`，HTTP 层映射 409；前端展示“先关闭 TUN 再切直连/清空代理”。
  实现时审计所有直接写 `globalProxy` 的入口，补单测防止绕过。
- 关闭 TUN 后恢复原有行为（包括现有直连回退与 502 自愈）。

### 4.7 Windows 提权 helper 协议与就绪核验

1. 主程序校验：Windows、mihomo 与 `wintun.dll` 可用、`GlobalProxy() != ""`、无残留 helper、
   当前非 TUN active；生成 `config.yaml`（0600）与 `helper-request.json`（0600，含 mihomo 路径、
   父 PID、随机 token、控制端口=0、超时参数）。
2. 用 `ShellExecuteExW(verb="runas")` 启动 `os.Executable() --tun-helper <request.json>`；
   用户取消 UAC → `elevation_cancelled`。
3. helper（已提权）读取并删除 request 文件，绑定 `127.0.0.1:0` 控制服务，写 `helper-state.json`
   （0600：port、token、mihomo pid、helper pid、dns listen 地址、状态），启动 mihomo，等待
   controller `/version` 就绪。
4. **就绪核验**：`/version` 只证明 mihomo 存活，不等于 TUN 生效。helper 额外核验：
   - 存在 mihomo 创建的 TUN 适配器（启用前后适配器快照比对，或按 mihomo 接口名识别）；
   - IPv4/IPv6 默认路由（`0.0.0.0/1`+`128.0.0.0/1` 或默认路由，`::/1`+`8000::/1`）指向该
     适配器；用 `GetIpForwardTable2`/适配器 API 实现（避免依赖 PowerShell 文本解析）。
   超时（默认 10s）或核验失败：终止 mihomo、清理状态、helper 上报 `tun_setup_failed` 并退出，
   主程序返回错误而非 `active`。
5. 主程序轮询状态文件/控制接口（总超时 20s）；成功后状态 `active`。
6. 关闭：主程序 `POST /shutdown`（Bearer token）→ helper 停止 mihomo、等待路由/适配器清理、
   删除状态文件、退出；主程序等待进程退出（超时 5s 强杀兜底）。
7. 运行期看门狗：helper 监控 mihomo 退出 → 1s/2s/4s 退避重启最多 3 次；成功则继续 `active`；
   仍失败则写 `error` 状态（`mihomo_exited`），helper 退出。主程序状态轮询感知后置 `error`
   （保留 `enabled=true` 语义，界面显示错误 + 关闭按钮），**`requireProxy` 保持为 true 直到
   显式 disable**。父进程监控用进程句柄等待而非仅 PID 轮询。
8. 控制接口仅监听回环、要求 `Authorization: Bearer <token>`；token 仅存在于 0600 文件；
   日志与 API 不输出 token/secret/上游凭据。

### 4.8 启动残留清理

- `Manager.initTun` / `Boot` 在启动时检查 `DataDir/tun/helper-state.json`：
  - 存在则尝试用其中的回环端口 + token 调用 `/shutdown`（超时 3s），并等待 helper/mihomo 退出
    （最多 5s）；
  - 成功则删除状态/配置文件，TUN 状态 `disabled`；
  - 无法终止（残留 helper 仍存活/权限不足）→ 状态置 `error`（`stale_tun_helper`），**阻止
    再次 enable** 并提示用户关闭残留进程/重启；不得报告为 `disabled`。
- helper 侧父进程句柄消失自动退出作为第二道清理（覆盖应用被强杀的常见情况）。

### 4.9 API 与设置

- `GET /api/tun/status`（鉴权同其它 API）：
  ```json
  {
    "supported": true,
    "enabled": true,
    "state": "active",          // disabled|enabling|active|error|unsupported
    "error": "",
    "error_code": "",
    "mihomo_path": "C:/.../mihomo.exe",
    "mihomo_version": "v1.x.x",
    "wintun_ok": true,
    "helper_pid": 1234,
    "mihomo_pid": 5678,
    "dns_addr": "127.0.0.1:xxxxx",
    "upstream_proxy": "http://***@host:port",
    "rules_summary": {"exempt_proxy_endpoints": 3, "exempt_local_proxy_procs": 1, "exempt_llm_hosts": 2},
    "since": "2026-12-15T10:00:00Z"
  }
  ```
- `POST /api/tun/enable`：无请求体；成功 200 + 状态；前置失败返回 4xx/5xx + `error_code`：
  `unsupported_platform` / `mihomo_missing` / `wintun_missing` / `mihomo_invalid` /
  `no_upstream_proxy` / `local_proxy_process_unresolved` / `stale_tun_helper` /
  `elevation_cancelled` / `helper_failed` / `startup_timeout` / `tun_setup_failed`。
- `POST /api/tun/disable`：幂等；正常 200 + 状态。
- `PUT /api/tun/settings`：`{"mihomo_path": "..."}`，持久化到 settings `tun.mihomo_path`
  （非 secret 明文；空表示自动探测）。
- 路径解析顺序：`CTF_PENTEST_MIHOMO_PATH` → settings `tun.mihomo_path` → `<exe 目录>/mihomo.exe`
  → `<exe 目录>/build/bin/mihomo.exe` → `PATH` 中 `mihomo.exe`；`wintun.dll` 必须在 mihomo
  同目录（缺失报错并提示放置位置）。
- 前端 `TunCard`：开关（开启前 confirm：整机接管、管理员授权、UDP 阻断、LLM 例外、崩溃已知
  限制）、状态徽标/错误文本、路径输入与保存、mihomo/wintun 诊断、轮询状态（3s，页面隐藏暂停）。

### 4.10 错误可观测性

- 错误分类可编程且可读（`error_code` + 中文消息）；helper 与 mihomo 日志落 `DataDir/tun/`
  （限制大小/轮转），启动/关闭/异常重启/父进程丢失/残留清理写应用日志；不记录凭据。

## 5. 测试与验收

### 5.1 自动化（不依赖真实 TUN/UAC/mihomo）

- `internal/tunproxy`：
  - 配置生成断言：TUN enable/auto-route/strict-route/dns-mode native/system stack、redir-host、
    无 RFC1918 DIRECT、UDP REJECT、MATCH→CTFP-PROXY、select 组默认 active 节点、节点名称稳定、
    http/https/socks5 节点映射与凭据、代理端点 DIRECT + nameserver-policy、LLM 主机/代理例外、
    本地代理进程 PROCESS 规则、配置 0600、secret 随机且不进日志/状态。
  - 路径解析优先级与缺失错误分类；版本探测解析；wintun 同目录检测。
  - 状态文件读写与 0600；helper 客户端 token 鉴权失败/超时。
  - `exemptions`：池成员的远端/本地端点分类、端口→进程注入桩、未解析本地进程返回错误。
- `server`：
  - TUN 开启前置条件（无全局代理、mihomo 缺失、wintun 缺失、非 Windows、本地代理进程未解析、
    残留 helper）返回对应 error_code。
  - TUN 非 disabled 时转发器 fail-closed：`GlobalProxy()==""` 且 requireProxy=true 时 CONNECT/
    HTTP 目标返回 502 + `X-CTFP-Egress-Error`；回环仍直连；关闭后恢复原直连语义。
  - 清空上游门禁：`POST /api/egress/direct`、settings 保存空 `global_proxy`、删除/禁用最后一个
    池成员、导入空池、清空 active URL 均返回 409 且 GlobalProxy 不变；TUN disabled 后放行。
  - 代理池 active 切换调用 `/select`；池成员变更触发 `/sync`；非 LLM 独立代理在 TUN 开启时
    回落统一出口（web_search/selfupdate/search engine/customtool 返回统一转发器）。
  - 启停状态机与 `/api/tun/status` 字段脱敏（上游凭据脱敏、无 secret/token）。
  - 启动残留清理：发现 helper-state 时调用 shutdown；失败进入 `stale_tun_helper` 并阻止 enable。
  - helper 交互用可注入 fake launcher（避免真实 UAC/进程）。
- `desktop` / helper：
  - 控制协议 handler 单测（token、status、sync、select、shutdown 幂等）。
  - 就绪核验：适配器/默认路由缺失 → `tun_setup_failed`（注入假路由表）。
  - 看门狗退避与父进程退出清理逻辑（可注入 clock/process checker/command runner）。
- 既有回归：`go test ./server ./internal/... ./desktop ./agent` 等受影响包全绿。
- 前端：TunCard/store 测试（状态渲染、开启确认、错误展示、禁用/轮询、门禁错误 409 展示）。

### 5.2 手工验收（Windows 11，真实 mihomo + wintun.dll）

1. 未配置全局代理时开启 → 明确拒绝（`no_upstream_proxy`）。
2. 放置 mihomo.exe 与 wintun.dll → 开启 → 出现 UAC → 授权后 TUN 状态 active、网卡/路由建立
   （helper 核验通过）；取消 UAC → `elevation_cancelled`，系统网络不受影响。
3. `curl ifconfig.me`、浏览器与 `nslookup` 均显示代理出口 IP；系统 DNS 经代理 DoH/DoT；
   `nslookup` 结果为真实 IP（非 198.18.x.x）。
4. 原始 TCP（`service-conn`、`nc`、fscan 端口扫描）与 Bash 内 `python socket` 均经代理；
   代理日志/抓包验证无直连目标流量。
5. 本地回环上游（如 127.0.0.1:7897）与远端上游（http/socks5）各验证一次：无路由回环、
   无 DNS 递归；本地代理进程豁免生效（PROCESS 规则命中日志可见）。
6. UDP：非 53 端口（如 QUIC/自定义 UDP）被阻断且日志可定位；HTTPS 仍可经 TCP 回退工作；
   直连公共解析器的原始 UDP 53 被阻断；子域名枚举/资产 DNS 探测经 mihomo 本地 DNS 正常。
7. 代理池切换：手动/健康/轮换切换后出口变化且无需重启 TUN（`/select`）；池成员增删
   触发 `/sync` 后例外规则同步；全部不健康时新流量被阻断/502，不出现直连；点“直连”被
   拒绝并提示先关闭 TUN；清空 global_proxy / 删最后一个池成员同样被拒绝。
8. LLM 例外：LLM 直连与 LLM 专用代理两种配置下，LLM 请求不经过全局代理池（其 base 主机/
   代理端点规则命中 DIRECT）；其他独立代理配置（如 web_search_proxy）被忽略并走统一出口。
9. 关闭 TUN / 退出应用 / 结束 helper：TUN 网卡与路由恢复，系统直连正常。强杀应用后重启：
   启动清理能终止残留 helper（或明确报 `stale_tun_helper`），不出现旧 TUN 残留但界面显示
   disabled 的状态。
10. 缺失 mihomo 或 wintun.dll：返回可读错误与放置说明，不自动联网下载。

## 6. 风险与待实现阶段验证项

- mihomo 配置字段/行为需按锁定版本真机校准：`dns-mode: native`（Windows）、`strict-route`
  与 Windows 防火墙副作用、`find-process-mode: always` + `PROCESS-NAME/PATH` 在 Windows 对
  UDP 与不同权限进程的可用性、`NETWORK,UDP,REJECT` 与 DNS native 的顺序语义、`redir-host`
  下 DOMAIN 规则对 TUN 连接的匹配。
- `wintun.dll` 与 mihomo 版本匹配、杀软误报与分发方式：v1 用户自备 + 明确路径/放置说明。
- Windows 11 多网卡/VPN/虚拟网卡下 `auto-route` + `strict-route` 的路由接管与回滚需真机验证；
  strict-route 添加的防火墙规则在异常退出后的清理需核验。
- 本地回环代理进程识别在服务/多用户/端口复用场景的失败路径必须 fail-closed；本地代理进程
  被豁免后其出网直连（它本身是代理）属预期。
- mihomo/helper 崩溃导致 OS 恢复默认路由（已知限制，见非目标）；后续可用 WFP/防火墙 kill
  switch 增强。
- 提权 helper 在应用被强杀/Windows 注销场景下的清理健壮性需真机验证。
- `dns-mode: native` 依赖较新 mihomo 版本；版本探测需校验最低版本，不满足则返回
  `mihomo_invalid` 并说明。
- 非 Windows 平台编译通过且 `enable` 返回 `unsupported_platform`。

## 7. 实施边界（供后续计划拆分）

预计为一个项目级改动，后续按以下顺序拆任务：

1. `internal/tunproxy` 配置生成（节点映射、例外/规则、DNS）+ 路径/版本发现 + helper 协议/
   状态文件（纯逻辑 + 单测）。
2. `server` TUN 状态机、API、转发器 requireProxy fail-closed、清空上游集中门禁、代理池/LLM
   变更钩子、非 LLM 独立代理回落、平台 DNS 工具接入 mihomo DNS listener。
3. Windows UAC 启动器 + `--tun-helper` 入口 + 就绪核验（适配器/默认路由）+ mihomo/父进程
   看门狗与清理 + 启动残留清理。
4. `BootHandle.Stop` 接入、前端 TunCard/store、文档（README/CHANGELOG）。
5. 集成测试、真机手工验收与配置字段校准。
