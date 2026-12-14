# 出口代理故障可观测/可切换 + fscan 失败区分 设计

**日期**：2026-12-13
**状态**：已确认，开始实施
**范围**：P0（出口链路 + fscan）；不做自动直连、不做 POC 指纹匹配（下一批）

## 目标

1. 出口代理失败时，工具和 AI 能明确识别为**平台代理故障**，而不是目标返回 502 / 没有开放端口。
2. 用户可一键临时切到直连（真实 IP 风险由用户确认），不必等代理恢复；代理恢复后可在代理池重新启用。
3. fscan 的启动失败、目标格式错误、0 目标、代理故障与“目标确实没有开放端口”可区分，并回传 stderr/退出码。

## 非目标

- 自动降级直连（默认不做；用户选择手动一键切换）。
- 修复目标地域封锁、第三方抓取站、目标漏洞不存在、登录验证码。
- POC 指纹匹配/共享 IP 去噪（下一批 P1）。

## 方案

| 方案 | 取舍 |
|------|------|
| 只在 UI 提示代理失败 | 工具仍返回 502，AI 会继续误判目标，解决不彻底 |
| **转发器标记 + sidecar 类型化错误 + 手动直连 + fscan 分类（选定）** | 改动集中在出口链路和 fscan，行为明确；直连需用户确认 |
| 自动直连 | 扫描不中断，但会静默暴露真实 IP，不符合本次选择 |

## 设计

### 1. 本地转发器标记

`server/forward_proxy.go` 的所有上游失败分支统一返回：

- HTTP 502
- 响应头 `X-CTFP-Egress-Error: proxy_unavailable`
- 正文 `proxy unavailable (egress upstream failed)`

常量与 sidecar 共享同一 wire 值（各自包内定义，值必须一致）。
覆盖：HTTP 转发、CONNECT 建连、无效上游 URL、SOCKS 拨号失败。

### 2. sidecar 识别

新增 `internal/pentesttools/core/egress.go`：

- `type EgressProxyError`，错误文本固定包含 `egress proxy unavailable`。
- `WrapEgressTransport(rt http.RoundTripper)`：
  - 响应头命中 `X-CTFP-Egress-Error: proxy_unavailable` → 关闭 body，返回 `EgressProxyError`；
  - `RoundTrip` 错误文本命中 `proxyconnect / proxy unavailable / connect to proxy / upstream proxy` → 返回 `EgressProxyError`（覆盖 HTTPS CONNECT 502）。
- `IsEgressProxyError(err)`。

应用到 sidecar 所有 HTTP 客户端：
`pentest/httpclient.go`、`jsfinder.go`、`ssti_jinja2.go`、`webfingerprint.go`、
`subdomain_collect.go`、`subdomain_engine.go`、`web/http_headers.go`。
packer_fuzzer 复用 jsfinderClient，自动覆盖。

桌面 `server/proxy_autoresume.go` 的 `isGlobalProxyDialFailure` 增加
`egress proxy` / `proxy unavailable` / `x-ctfp-egress-error` 关键词，
让工具错误触发既有的任务暂停/重连逻辑。

MCP instructions 增加：502 + 上述标记 = 平台出口故障，不是目标响应；停止对该目标的结论并提示用户切直连。

### 3. 手动直连

- 新 REST：`POST /api/egress/direct` → `Manager.activateProxyID("", "manual-direct")`，
  清空 `global_proxy` 与代理池 active（持久化），并唤醒代理重连成功的任务。
- 顶栏 `EgressIpChip` 在探测失败时显示「直连」按钮；点击先 `window.confirm` 提示会暴露真实 IP，
  成功后刷新出口 IP；恢复代理时到「设置 → 代理池」重新激活任一代理。
- 前端 `useEgressIpStore` 增加 `setDirect()`；API 层新增 `setEgressDirect()`。

### 4. fscan 可靠性

`internal/pentesttools/tools/pentest/port_scan.go`：

- **target 校验**（BuildCommand）：
  - 拒绝 `http(s)://` URL：提示用 IP/CIDR/域名，Web 目标用 http_headers/dir_enum；
  - 拒绝 `host:port`：端口用 `ports` 参数；
  - 文件路径（含 `/`/`\` 且非 CIDR）不存在 → 明确报错。
- **输出解码**：复用 `sdDecodeRespText`（UTF-8 严格 → GB18030 → 替换），避免 Windows 乱码。
- **分类**（Run）：
  - 退出码非 0 → `ResultError`，带 stderr/命令；
  - stdout/stderr 命中代理故障关键词 → `ResultError`，错误文本含 `egress proxy unavailable`；
  - `已扫描 0 个目标` 且没有解析到端口 → `ResultError`，提示 target 格式/DNS/不可达；
  - `发现 0 个开放端口` 且 `已扫描 N>0 个目标` → 成功，`total=0`，附加 `scanned_targets` 与摘要；
  - 解析到端口 → 成功，附加 `scanned_targets`。
- 解析 `已扫描 (\d+) 个目标` / `发现 (\d+) 个开放端口` 写入 Data。

## 测试

- forward_proxy：上游不可达的 HTTP 请求返回 502 + 标记头 + 正文。
- core egress：标记头响应、`proxyconnect` 错误、正常响应透传。
- `isGlobalProxyDialFailure` 新关键词。
- `/api/egress/direct`：清空代理并返回 direct。
- fscan：URL/host:port 拒绝、0 目标错误、0 端口成功、代理故障错误、GBK 输出解码。
- 前端：EgressIpChip 失败时出现直连按钮，确认后 POST；store 测试。

## 风险

- 直连会暴露真实出口 IP：必须由用户确认；不做自动切换。
- 关键词 `proxy unavailable` 可能误伤目标返回的同名文本：同时要求 502 头/代理错误上下文；sidecar 的 header 检查是权威路径，文本匹配仅用于 CONNECT 错误。
- fscan 输出格式随版本变化：分类以解析到的端口优先，摘要缺失时不误报。
