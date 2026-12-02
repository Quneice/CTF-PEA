# HTTP 爆破工作台（Fuzzer / Intruder）实施计划

**Goal:** 请求报文 `{{name}}` 占位符 + 字典 → 四种攻击模式批量替换发送 → 实时记录/过滤响应。
**Architecture:** server 包内纯函数组合引擎（可表驱动测试）→ 复用重放器发送核心（抽取 `sendStructured`）的 worker 池 → 内存会话（LRU 20）+ REST/SSE → 前端 `/fuzzer` 页（store + SSE refcount，与拦截页同模式）。字典解析放前端（dicts 在边车代理后，前端 `getDictionary(id)` 转成 payload 数组，后端只收具体列表）。
**Tech Stack:** Go（net/http、SSE、goroutine 池）、React/zustand/vitest。
**Spec:** `docs/superpowers/specs/2026-12-01-fuzzer-intruder-design.md`
**设计修正（账本用）:** 设计稿 `payloads:{dict_id|raw}` 改为仅 `raw`（前端解析字典）——dicts 服务在边车代理后，主进程无存储访问；副作用：后端无需 dicts 依赖。

## Global Constraints

- 占位符 `{{name}}`：名称 `[A-Za-z0-9_-]{1,64}`，同一名称可多次出现，替换为全部出现点
- 组合总数上限 **100_000**（创建时拒绝，400）；位置数上限 **16**；单条 payload ≤ **64KiB**
- 并发数 1–50，默认 **5**；单攻击结果上限 **5000** 条（超出丢弃并计数）；会话上限 **20**（LRU 驱逐最老）
- 结果 body 预览截断 **64KiB**
- 模板请求行必须**绝对 URL**（与重放器一致）；每个 combo 的 URL 都过 `repeaterCheckURL`
- 「记录到流量历史」默认关；开 = `use_recording_proxy=true`（复用重放器机制）
- SSE：连接即发 `event: snapshot`，之后 `event: result` / `event: done`；断线重连 = 重新 GET 全量 + 重订阅
- Go 测试全绿；前端 vitest 全量 + `npx tsc --noEmit` 绿（存量 flake：taskDetailTabs、server task_admission——门槛=失败集与基线一致）；完成后 `wails build`

## Review Focus

1. **组合爆炸内存**（bomb 乘积）→ Task 3 创建时 CountFuzzCombos 超限 400 测试
2. **替换后 Content-Length 失配** → Task 1 ApplyFuzzTemplate CL 重算断言
3. **stop/断连竞态** → Task 2 stop 语义测试 + Task 3 SSE cancel 测试（真实 server + 分帧读取，禁 ResponseRecorder 轮询）
4. **SSRF**：payload 替换后指向元数据/环回 → `sendStructured` 内部必须自带 `repeaterCheckURL`（不能只留在 sendRepeater 入口）；Task 2 用例：payload 指 `http://169.254.169.254/` → 结果带 error 且目标未收到请求
5. **SSE 订阅泄漏** → Task 3 cancel 后 handler 退出断言

---

### Task 1: 组合引擎与模板替换（纯函数）

**Files:**
- Create: `server/fuzzer_engine.go`
- Test: `server/fuzzer_engine_test.go`

**Interfaces:**
- Produces:
  - `type FuzzMode string`；常量 `FuzzSniper / FuzzBatteringRam / FuzzPitchfork / FuzzClusterBomb`
  - `func ParseFuzzPositions(raw string) []string`（按出现序去重）
  - `func CountFuzzCombos(mode FuzzMode, lens []int) int`（sniper=Σ；ram=lens[0]（全 0→0）；pitchfork=min；bomb=∏；任一 0→0）
  - `func BuildFuzzCombos(mode FuzzMode, positions []string, sets map[string][]string) ([]map[string]string, error)`（positions/sets 键不一致→error；超 16 位置→error）
  - `func ApplyFuzzTemplate(raw string, combo map[string]string) string`（全部出现点替换；若头部含 Content-Length → 按替换后 body 长度重算；无 `\r\n\r\n` 分隔 → 原样返回头部分不重算）
  - 常量 `FuzzMaxPositions = 16`

- [ ] **Step 1: 失败测试**（表驱动）：
  - `TestParseFuzzPositions`：`{{a}}…{{b}}…{{a}}` → `[a b]`；`{{bad name!}}` 忽略；无占位符 → 空
  - `TestCountFuzzCombos`：sniper `[2,3]`→5；ram `[4]`→4；pitchfork `[2,5,7]`→2；bomb `[2,3]`→6；任一 0→0；空→0
  - `TestBuildFuzzCombos`：四模式各断言完整组合（sniper 单位置轮流其余保持空替换；ram 同 payload 进所有位置；pitchfork 配对；bomb 积）；sets 键失配 → error；17 位置 → error
  - `TestApplyFuzzTemplate`：URL 路径 + header 值 + body 同名多出现全替换；含 CL 头替换后 body 变长 → CL 重算正确；无 CL 头 → 不新增
- [ ] **Step 2:** `go test ./server/ -run 'TestParseFuzzPositions|TestCountFuzzCombos|TestBuildFuzzCombos|TestApplyFuzzTemplate' -count=1` 确认编译失败
- [ ] **Step 3:** 实现——正则 `\{\{\s*([A-Za-z0-9_-]{1,64})\s*\}\}`；CL 重算：按首个 `\r\n\r\n` 切分，头部 `(?im)^content-length:.*$` 行替换为 `Content-Length: <len(body)>`（保持其它头不动）
- [ ] **Step 4:** 同命令全绿 + `go build ./...`
- [ ] **Step 5:** Commit `feat(fuzzer): 占位符解析、四种组合引擎与模板替换`

### Task 2: 发送核心抽取 + 攻击会话引擎

**Files:**
- Modify: `server/repeater.go`（抽取发送核心；入口校验保持）
- Create: `server/fuzzer_session.go`
- Test: `server/fuzzer_session_test.go`（现有 repeater_test.go 必须保持绿）

**Interfaces:**
- Consumes: Task 1 全部
- Produces:
  - `func (s *Server) sendStructured(ctx context.Context, in repeaterSendRequest) repeaterSendResponse`——含超时钳制、Header 应用（Host 特例）、`repeaterCheckURL(u)` **在函数内**、传输构造、重定向策略、错误脱敏；`sendRepeater` 改为校验入参后调用它
  - `type fuzzResult struct{ Index int `json:"index"`; Combo map[string]string `json:"combo"`; Status int `json:"status"`; RespLen int `json:"resp_len"`; ElapsedMs int64 `json:"elapsed_ms"`; Error string `json:"error,omitempty"`; Body string `json:"body"` }`（Body 截断 64KiB）
  - `type fuzzSession`（mu 保护：results、done、stopped、dropped；subs chan 广播 + cancel，模式同 traffic/intercept）与 `func (s *Server) startFuzz(id string, sess *fuzzSession)`（goroutine 池 + WaitGroup；stop chan 广播）
  - `type fuzzOpts struct{ templateRaw string; mode FuzzMode; positions []string; sets map[string][]string; concurrency int; recordTraffic bool }`

- [ ] **Step 1: 失败测试**：
  - `TestFuzzEngineRunsAllCombos`：httptest 目标计数并回显 body 中 payload → 6 combos（bomb 2×3）全部恰好一次、status/len 记录正确
  - `TestFuzzSSRFBlocked`：模板 URL 为 `{{host}}`，payload 集 `[127.0.0.1:1, 169.254.169.254]` → 结果两条都带 error（checkURL 拒绝），目标计数 0
  - `TestFuzzStopMidRun`：目标延迟 200ms、50 combos、并发 2 → 启动后立即 Stop → done=true、结果数 < 50、WaitGroup 退出（`startFuzz` 返回 done chan）
  - `TestFuzzResultCapDrops`：人为 5010 combos（小模板）→ results 长度 5000、dropped>0
  - 现有 `go test ./server/ -run TestRepeater -count=1` 仍绿（抽取无行为变化）
- [ ] **Step 2:** 确认失败（未抽取/未实现）
- [ ] **Step 3:** 实现——sendStructured 抽取（sendRepeater 内 timeout 钳制之后的所有逻辑整体搬移，入口校验不动）；fuzzSession：startFuzz 内 combos=BuildFuzzCombos，worker `for combo := range next()`（用带锁游标或预生成索引 channel；≤100k 预生成索引 channel 可接受），每 combo：ApplyFuzzTemplate → `http.ReadRequest` → 组 repeaterSendRequest（URL=req.URL.String()，Headers=flat map，Body，Host 头已由 net/http 剥离→从 req.Host 取）→ sendStructured → 结果 append + notify；select stop.Done()
- [ ] **Step 4:** `go test ./server/ -run 'TestFuzz|TestRepeater' -count=1` + `go build ./...` 绿
- [ ] **Step 5:** Commit `feat(fuzzer): 发送核心抽取与攻击会话引擎（并发/停止/上限）`

### Task 3: REST + SSE 端点

**Files:**
- Create: `server/fuzzer.go`（handler + 会话注册表）
- Test: `server/fuzzer_rest_test.go`

**Interfaces:**
- Consumes: Task 1/2 全部；`openSSE` 前端已有
- Produces:
  - `POST /api/fuzzer/attacks` body `{template_raw, mode, concurrency, record_traffic, payloads: map[string][]string}` → 校验（位置解析非空且与 payloads 键完全一致 400；CountFuzzCombos≤100_000 否则 400；payload 单条≤64KiB 400；mode 白名单 400；并发钳制 1–50）→ `{attack_id, total}`
  - `GET /api/fuzzer/attacks` → `[{attack_id, mode, total, done, result_count, dropped, created_at}]`
  - `GET /api/fuzzer/attacks/{id}` → 元数据 + `results` + `dropped`（未知 404）
  - `POST /api/fuzzer/attacks/{id}/stop` → `{ok:true}`（未知 404）
  - `GET /api/fuzzer/attacks/{id}/stream` → SSE `snapshot`(全量 results) → `result`(逐条) → `done`；15s keepalive；cancel 即退订
  - 会话注册表：`map[id]*fuzzSession` + 创建序；>20 驱逐最老（含进行中的不允许驱逐→跳过最老的进行中会话驱逐其次老）

- [ ] **Step 1: 失败测试**（参照 server/traffic_intercept_test.go 的构造风格；SSE 用真实 httptest.NewServer + 分帧读取）：
  - `TestCreateFuzzAttack`：合法创建 → {attack_id,total=6}；未知位置名 400；缺位置字典 400；bomb 100001 组合 400；payload 64KiB+ 400；mode 非法 400
  - `TestFuzzDetailAndStop`：跑真实 httptest 目标 → detail 轮询至 done、结果 6 条；stop 未知 id 404
  - `TestFuzzStream`：连接 → snapshot 帧中途 result 帧 → done 帧；cancel 后 handler 退出
  - `TestFuzzSessionLRU`：造 21 个（前 20 done）→ 第 21 个创建后 GET 列表长 20 且最老被驱逐；进行中最老不被驱逐
- [ ] **Step 2:** 确认失败
- [ ] **Step 3:** 实现——路由注册进 Handler()（traffic 路由块之后）；attack_id = `fmt.Sprintf("fz%d", time.Now().UnixNano())` 或原子计数
- [ ] **Step 4:** `go test ./server/ -run 'TestCreateFuzz|TestFuzzDetail|TestFuzzStream|TestFuzzSession' -count=1` + 全包绿（flake 基线规则适用）
- [ ] **Step 5:** Commit `feat(fuzzer): 攻击 REST/SSE 端点与会话管理`

### Task 4: 前端 store（useFuzzStore）

**Files:**
- Create: `frontend/src/stores/useFuzzStore.ts`
- Test: `frontend/src/stores/__tests__/useFuzzStore.test.ts`

**Interfaces:**
- Consumes: Task 3 端点；`openSSE`；`listDictionaries/getDictionary`（`lib/dictionaryTypes`）
- Produces:
  - `export function parseFuzzPositions(text: string): string[]`
  - `export function filterFuzzResults(results: FuzzResultDto[], f: {status: string; minLen: string; maxLen: string; contains: string}): FuzzResultDto[]`
  - store state：`templateText/mode/concurrency/recordTraffic/payloadSources: Record<string,{kind:'dict';dictId:string}|{kind:'raw';text:string}>/resolvedPayloads: Record<string,string[]>` + attack 运行态 `attackId/total/results/done/dropped/sseConnected`
  - actions：`setTemplate/importTemplate(raw)/setMode/setConcurrency/toggleRecordTraffic/setPayloadSource(pos,src)/loadDictEntries(pos,dictId)(调 getDictionary 转entries[].path)/setRawPayloads(pos,text)/start()/stop()/acquire()/release()/reset()`
  - `resolvePayloads`：source kind=dict → getDictionary(id).entries[].path；kind=raw → text 按行分割去空

- [ ] **Step 1: 失败测试**：
  - `parseFuzzPositions`：多位置有序去重；无占位符 []
  - `filterFuzzResults`：状态码过滤 / 长度区间 / contains 子串
  - `start`：fetchMock 断言 POST body（template_raw/mode/concurrency/record_traffic/payloads）→ attackId/total 写入 → FakeEventSource 连接 `/api/fuzzer/attacks/<id>/stream`
  - SSE：`snapshot` 替换 results；`result` 追加；`done` 置 done；refcount 归零 close（复用拦截页 FakeEventSource 模式）
  - `stop`：POST `/stop`
  - `loadDictEntries`：mock getDictionary → resolvedPayloads[pos] = entries[].path
- [ ] **Step 2:** 确认失败
- [ ] **Step 3:** 实现——SSE 复用 openSSE（events: ['snapshot','result','done']）；acquire/release refcount 同拦截页
- [ ] **Step 4:** `npx vitest run src/stores/__tests__/useFuzzStore.test.ts` + `npx tsc --noEmit` 绿
- [ ] **Step 5:** Commit `feat(ui): 爆破 store（位置解析/payload 解析/SSE 结果流）`

### Task 5: FuzzerPage + 组件

**Files:**
- Create: `frontend/src/pages/FuzzerPage.tsx`、`frontend/src/components/fuzzer/FuzzTemplateEditor.tsx`、`frontend/src/components/fuzzer/FuzzPositionsPanel.tsx`、`frontend/src/components/fuzzer/FuzzResultsTable.tsx`
- Test: `frontend/src/pages/__tests__/fuzzerPage.test.tsx`

**Interfaces:**
- Consumes: Task 4 store；`useToastStore`；`Drawer`（common）
- Produces: 页面组装（布局自由度在实现者）；结果列 = #/payload/状态/长度/耗时

- [ ] **Step 1: 失败测试**：
  - 渲染：模板 textarea（aria-label 请求模板）、模式下拉、并发输入、记录流量 checkbox、启动按钮、预计总数 0
  - 输入模板含 `{{pwd}}` → positions chip `pwd` 出现；位置面板 raw 输入两行 → 预计总数更新（sniper 下 =2）
  - 点击启动 → POST /api/fuzzer/attacks 一次；FakeEventSource 连接
  - SSE result 两条后结果表 2 行（payload/status/长度/耗时 列值断言）；状态过滤选 404 → 只剩匹配行
  - 行点击 → Drawer 内响应 body 可见
- [ ] **Step 2:** 确认失败
- [ ] **Step 3:** 实现——页面组合组件；Drawer 用 common/Drawer；结果行 payload 列显示 `k=v` join
- [ ] **Step 4:** `npx vitest run src/pages/__tests__/fuzzerPage.test.tsx` 绿
- [ ] **Step 5:** Commit `feat(ui): 爆破工作台页面（模板/位置/结果表/过滤）`

### Task 6: 路由/侧栏/Repeater 互通 + 全量门禁

**Files:**
- Modify: `frontend/src/router/index.tsx`（lazy `/fuzzer`）
- Modify: `frontend/src/layouts/AppLayout.tsx`（**用户 WIP 文件——手术法只加侧栏项 + icon 导入**）
- Modify: `frontend/src/stores/useRepeaterStore.ts`（`sendToFuzzer()` = useFuzzStore.importTemplate(requestText)）
- Modify: `frontend/src/components/repeater/RepeaterWorkbench.tsx`（「发送到 Fuzzer」按钮 → action + navigate('/fuzzer')）
- Test: `frontend/src/stores/__tests__/useRepeaterStore.test.ts`（追加 sendToFuzzer 用例）

- [ ] **Step 1: 失败测试**：`sendToFuzzer` 后 useFuzzStore.templateText == repeater requestText
- [ ] **Step 2:** 确认失败
- [ ] **Step 3:** 实现——路由 lazy；侧栏「爆破」(icon `Target`，置于重放器后)；RepeaterWorkbench 按钮紧邻现有 send
- [ ] **Step 4:** `npx vitest run`（失败集==基线）+ `npx tsc --noEmit` + `go build ./...`
- [ ] **Step 5:** Commit `feat(ui): 爆破页路由/侧栏与 Repeater 互通`
- [ ] **Step 6:** `wails build` 出 exe
