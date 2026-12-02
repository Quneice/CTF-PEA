# HTTP 爆破工作台（Fuzzer，Burp Intruder 类）设计

日期: 2026-12-01 ｜ 状态: 待批准

## 意图

在平台内提供 Burp Intruder 式模糊测试：在请求报文中标记 `{{...}}` 占位符 → 每个位置加载字典 → 系统按攻击模式组合替换后批量发送 → 实时记录状态码/长度/耗时/响应原文，支持过滤分析。复用现有重放器发送链路与 dicts 字典服务。

已确认决策：占位符语法 `{{...}}`；四种攻击模式全做；攻击流量是否进 HTTP history 做成开关、默认关。

## 目标

- 请求模板为 raw HTTP 报文，`{{name}}` 可出现在请求行/头/体的任意位置、可重复出现
- 四种攻击模式：Sniper（单字典逐位置）、Battering ram（同字典填全部位置）、Pitchfork（多字典并行配对）、Cluster bomb（笛卡尔积）
- payload 来源（每个位置独立配置）：内置 dicts 服务词条（`/api/pentest-tools/dicts`）或粘贴文本（每行一条）；v1 不做文件上传
- 后端引擎执行：并发数可配（默认 5），可停止；SSE 实时推送结果；攻击会话驻留内存可回看
- 结果表：payload 组合、状态码、响应长度、耗时；行点击查看响应原文（截断上限同重放器 2MiB→结果内 64KiB 预览，完整响应不入库）；按状态码/长度/关键词过滤
- 「记录到流量历史」勾选框（默认关）：勾上时经本机 MITM 代理发送（复用重放器 `use_recording_proxy` 机制），流量自动进历史
- 与重放器互通：Repeater 页「发送到 Fuzzer」带入当前报文

## 非目标（v1）

payload 处理规则（编码/哈希）、grep-match 高亮规则、请求宏、递归 grep、结果图表、攻击持久化（重启后丢失）、文件上传字典、OOB 协同。

## 反目标

- 不绕过 `repeaterCheckURL` 的目标约束（元数据/环回地址防护保持）

## 架构

### 后端（server/fuzzer.go + server/fuzzer_engine.go）

- `POST /api/fuzzer/attacks`
  `{template_raw, mode, payloads: {position: {dict_id} | {raw: string}}, concurrency, record_traffic}`
  → 校验：模板占位符集合与 payloads key 一致（未知位置 400）；组合总数上限（如 100_000，超出 400）
  → 返回 `{attack_id, total}`
- 组合引擎（纯函数，表驱动测试）：
  - Sniper：对每个位置轮流，遍历该位置字典，其余位置**保持模板原值**
  - Battering ram：全部位置同一字典，同一 payload 同时替换所有位置
  - Pitchfork：位置 i 用字典 i 的第 i 条并行推进，长度 = min(各字典)
  - Cluster bomb：各位置字典笛卡尔积
- 发送 worker：goroutine 池 + 每结果回调；替换后重算 Content-Length（自动模式，v1 无选项）；复用从 repeater.go 抽出的共享发送函数（同超时/2MiB 上限/TLS 选项/SSRF 检查）
- 会话：`map[attackID]*fuzzSession`（结果切片 + 进度计数 + done + stop chan），LRU 上限 20 个会话；结果条数上限 5000（超出丢弃并计数 `dropped`）
- `GET /api/fuzzer/attacks` → 存活会话列表；`GET /api/fuzzer/attacks/{id}` → 元数据+全量结果；`GET /api/fuzzer/attacks/{id}/stream` → SSE（`event: result` 增量、`event: done`）；`POST /api/fuzzer/attacks/{id}/stop`
- SSE 断线重连：前端重新 GET 全量后再订阅（不做 since 游标）

### 前端（stores/useFuzzerStore.ts + pages/FuzzerPage.tsx + components/fuzzer/*）

- 路由 `/fuzzer`，侧栏「爆破」（重放器之后）
- 模板编辑器：raw 报文 textarea；输入防抖解析出位置列表（复用/参照 repeater 的 `parseRawRequest` 展示方法与 URL）
- 位置面板：每个位置配 payload 源（内置字典下拉 / 粘贴文本）+ 词条数预览
- 控制条：模式下拉、并发数、记录流量勾选、预计总数、启动/停止
- 结果表：实时追加（SSE），列 = #/payload 组合/状态/长度/耗时；过滤条（状态码、长度区间、payload 包含）；行点击抽屉看响应原文
- `useRepeaterStore` 加 `sendToFuzzer()`：当前报文 → navigate('/fuzzer')（对应 fuzzer 页接收模板草稿）
- SSE 复用 `openSSE`；组件卸载停止攻击？**否**——攻击后台继续，回页面重新挂接（会话在后端）

## 约束

- Go：引擎/组合逻辑表驱动测试（单位置、空字典、字典长度不齐、模板无占位符、未知位置名、总数上限、并发计数、stop 语义、结果丢弃计数）
- 前端：vitest 全量 + `npx tsc --noEmit` 绿
- 完成后 `wails build` 出 exe
