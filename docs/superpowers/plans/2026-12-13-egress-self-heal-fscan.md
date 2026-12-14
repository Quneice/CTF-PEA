# 出口自愈 + fscan 可靠性实施计划

**Goal:** 代理故障可识别、可一键切直连；fscan 失败不再伪装成“0 端口”。
**Spec:** `docs/superpowers/specs/2026-12-13-egress-self-heal-fscan-design.md`

## Global Constraints

- 不自动直连；直连必须用户确认。
- wire 值 `X-CTFP-Egress-Error: proxy_unavailable` 在桌面与 sidecar 必须一致。
- 复用现有代理池/暂停重连逻辑，不重写。
- 新文件 gofmt；旧文件只格式化自身改动行。

## Task 1: sidecar egress 错误识别

**Files:** Create `internal/pentesttools/core/egress.go`, `egress_test.go`; Modify clients.
- `EgressProxyError`、`WrapEgressTransport`、`IsEgressProxyError`。
- 包装 `newProbeClient`、`jsfinderClient`、ssti、webfingerprint、subdomain collect/engine、web/http_headers。
- Test: marker response、`proxyconnect`、正常透传。
- Test: `IsGlobalProxyDialFailure` 关键词（server 包）后续 Task 2。

## Task 2: 转发器标记 + 引擎识别

**Files:** Modify `server/forward_proxy.go`, `server/proxy_autoresume.go`; tests.
- 统一 `writeEgressUnavailable`。
- `isGlobalProxyDialFailure` 增加关键词。
- Test: 上游不可达 HTTP → 502 + header；dial failure 关键词命中。

## Task 3: 一键直连

**Files:** Modify `server/server.go` (route), `server/proxy_pool.go` or new `server/egress_direct.go`; frontend API/store/chip; tests.
- `POST /api/egress/direct` → activateProxyID("", "manual-direct") + proxyReconnectSuccess。
- `useEgressIpStore.setDirect`；EgressIpChip 失败时显示「直连」，confirm 后调用。
- Test: handler clears proxy; chip test.

## Task 4: fscan 分类

**Files:** Modify `internal/pentesttools/tools/pentest/port_scan.go`, `port_scan_test.go`.
- target 校验（URL/host:port/文件）。
- 输出 GBK 解码。
- 分类函数 + Data `scanned_targets`。
- Tests: 拒绝 URL/host:port；0 目标错误；0 端口成功；代理错误；GBK。

## Task 5: 文档、回归、构建

- MCP instructions + docs/pentest-tools.md + CHANGELOG。
- `go test ./internal/pentesttools/... ./server ./agent`（受影响的包）。
- 前端 `npm test` + `tsc`。
- 重建 sidecar + desktop。
