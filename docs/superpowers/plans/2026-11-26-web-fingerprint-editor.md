# Web 指纹库编辑与识别优化 Implementation Plan

**Goal:** 为 `web-fingerprint` 增加可编辑、可恢复的用户指纹库，并修复重复静态指纹重复计分。

**Architecture:** 新增 `internal/pentesttools/fingerprints` 包：嵌入 1.3 万 CMS 基础库，按 CMS 读取 `%APPDATA%/CTF-PENTEST-tools/fingerprints/<id>.json` 覆盖，合并成不可变快照。引擎改用快照并为每条静态指纹去重计分；REST `/api/fingerprints` 与 GUI 管理器负责查询/编辑/恢复。

**Tech Stack:** Go 1.26、`go:embed`、JSON、SQLite 无关的原子文件写入、React 18、Vitest。

**Spec:** `docs/superpowers/specs/2026-11-26-web-fingerprint-editor-design.md`

## Global Constraints

- 内置库文件 `cms_fingerprints.json` 随 sidecar 嵌入且只读；用户改动只写数据目录。
- 覆盖文件路径 `%APPDATA%/CTF-PENTEST-tools/fingerprints/<id>.json`；ID 只允许 `[A-Za-z0-9._-]`、≤128、拒绝 `.`/`..`/分隔符/Windows 保留设备名/大小写冲突。
- 扫描快照只含 `enabled=true` 的 CMS；恢复内置/删除自定义 = 删除覆盖文件。
- 静态指纹同一 pattern 在一次扫描中最多计一次分；保存时正则必须可编译。
- 列表服务端分页，`page_size` 默认 50、上限 200；GUI 不一次渲染 13k。
- 保留现有工具参数、阈值、路径探测开关和结果字段兼容性；新增字段只增不删。
- 测试命令：Go 用 `go test ./... -count=1`（已知 `intercept` 包既有失败）；前端 `npx vitest run` + `npx tsc --noEmit`。

## Review Focus

- 覆盖/重置/禁用语义与 Windows 大小写文件名冲突：`TestStoreOverrideResetDisable`、`TestStoreRejectsInvalidIDs`。
- 保存的坏正则/越界置信度被拒绝：`TestStoreValidation`。
- 重复 pattern 只计一次分：`TestStaticFingerprintDeduplicatesRepeatedMatches`。
- 用户库改动立即影响扫描、禁用后不命中：`TestWebFingerprintCustomLibraryLifecycle`。
- 13k 列表分页/搜索/筛选不返回全量：`TestFingerprintsAPIListPagination`。
- GUI 编辑 payload 字段与后端一致、结果详情可展开：`fingerprintManager.test.tsx`、`webFingerprintPanel.test.tsx`。

---

### Task 1: 指纹存储包与数据迁移

**Files:**
- Move: `internal/pentesttools/tools/pentest/data/cms_fingerprints.json` → `internal/pentesttools/fingerprints/data/cms_fingerprints.json`
- Create: `internal/pentesttools/fingerprints/fingerprints.go`
- Create: `internal/pentesttools/fingerprints/fingerprints_test.go`
- Create: `internal/pentesttools/fingerprints/validate.go`

**Interfaces:**
- Produces:
  - `type Database struct { Version,Description string; CMS map[string]*CMSEntry; Sources map[string]string }`
  - `type CMSEntry struct { Name,Category string; Fingerprints Fingerprints; Vulnerabilities []Vulnerability }`
  - `type Fingerprints struct { StaticStrings []StaticString; FileHashes []FileHash; Paths []Path }`
  - `type StaticString struct { Pattern,Location string; Confidence *float64; IsRegex bool; Description string }`
  - `type FileHash struct { Path,Hash,Algorithm string; Confidence *float64; Description string }`
  - `type Path struct { Path,Method string; StatusCode json.RawMessage; Confidence *float64; ResponsePattern,Description string }`
  - `type Vulnerability struct { ID,Name,Severity,AffectedVersions,ExploitPath string; References []string }`
  - `type Document struct { SchemaVersion int; ID string; Enabled bool; Name,Category string; Fingerprints Fingerprints; Vulnerabilities []Vulnerability; Builtin,Overridden bool; UpdatedAt string }`
  - `type Summary struct { ID,Name,Category string; Builtin,Overridden,Enabled bool; StaticCount,HashCount,PathCount,VulnCount int; UpdatedAt string }`
  - `type ListOptions struct { Query,Filter string; Page,PageSize int }`
  - `type ListResult struct { Items []Summary; Total,Page,PageSize int; Counts map[string]int }`
  - `type Stats struct { Builtin,Overridden,Custom,Disabled int; Version string }`
  - `func LoadEmbedded() (*Database, error)`
  - `func NewStore(dir string) (*Store, error)`
  - `func (s *Store) Snapshot() *Database`
  - `func (s *Store) Stats() Stats`
  - `func (s *Store) List(opts ListOptions) ListResult`
  - `func (s *Store) Get(id string) (*Document, error)`
  - `func (s *Store) Save(doc *Document) (*Document, error)`
  - `func (s *Store) Delete(id string) (reset bool, err error)`
  - `func ValidID(id string) bool`
  - `var ErrNotFound = errors.New("指纹不存在")`, `ErrInvalidID`, `ErrInvalidDoc`

- [x] **Step 1: 写失败测试** — 新测试文件断言：
  - `List` 默认 50 条、总数 ≥13,000（有效 13,466），`Query="wordpress"` 命中 id `wordpress`，`Filter="overridden"` 为空。
  - `Get("wordpress")` 返回 Name 且 StaticCount>0；`Save` 修改 description/pattern 后 `NewStore(dir).Get` 能看到；`Delete("wordpress")` 返回 reset=true 且恢复原描述。
  - 自定义 `Document{ID:"my-fp",Name:"My FP",Enabled:true,...}` 保存后出现在 `Filter="custom"`；删除返回 reset=false；禁用自定义后 `Snapshot().CMS["my-fp"]` 不存在，但 `Get` 仍返回 Enabled=false。
  - 非法 ID（`""`,`../x`,`a/b`,`.`、`..`、`con`、超长）、坏正则、confidence 1.5、未知 id 均报错；大小写冲突 `OPS`/`ops` 被拒绝。
  - `TestStoreOverrideResetDisable`、`TestStoreRejectsInvalidIDs`、`TestStoreValidation` 均先 RED。
- [x] **Step 2: 运行失败** — `go test ./internal/pentesttools/fingerprints -count=1`，预期 `undefined: NewStore` / `Database`。
- [x] **Step 3: 实现**
  - 移动 JSON 并 `//go:embed data/cms_fingerprints.json`；`LoadEmbedded` 用 `sync.Once` 解析，给所有 CMS 标记 source `builtin`。
  - `Store`：`writeMu sync.Mutex`、`mu sync.RWMutex`，缓存 `base`（嵌入指针）、`user map[string]*Document`、`effective *Database`、`summaries []Summary`。
  - `Save`：校验/规范化 → 原子写临时文件 + Rename → 更新 user/effective/summaries；`Delete` 删除文件并重建。
  - `Snapshot` 返回当前不可变 `*Database`（扫描期间可继续用旧快照）。
  - `List` 过滤/搜索/分页与 counts；`Stats` 统计内置、覆盖、自定义、禁用。
  - `validate.go` 复用规则：正则 `regexp.Compile("(?i)"+pattern)`、状态码 int/[]int、confidence 0–1、路径/描述/漏洞长度、Windows 保留名。
- [x] **Step 4: 运行通过** — `go test ./internal/pentesttools/fingerprints -count=1` → `ok`。
- [x] **Step 5: 提交** — `git add internal/pentesttools/fingerprints && git commit -m "feat(fingerprints): add embedded store with user overrides"`。

### Task 2: 引擎去重、快照集成与命中详情

**Files:**
- Modify: `internal/pentesttools/tools/pentest/fingerprint_engine.go`
- Modify: `internal/pentesttools/tools/pentest/webfingerprint.go`
- Modify: `internal/pentesttools/tools/pentest/fingerprint_engine_test.go`
- Modify: `internal/pentesttools/tools/pentest/web_fingerprint_test.go`

**Interfaces:**
- Consumes: `fingerprints.Store`, `fingerprints.Document`, `fingerprints.Database`, `Stats`.
- Produces:
  - Type aliases in `pentest`: `fingerprintDB = fingerprints.Database`, `cmsEntry = fingerprints.CMSEntry`, etc.
  - `NewWebFingerprintTool(proxyURL string, stores ...*fingerprints.Store) core.Tool`.
  - `Data.rows[]` adds `source` (`builtin|overridden|custom`) and `matched_fingerprints` (array of `{type,score,detail,fingerprint}`).
  - Stdout library line includes `内置+用户覆盖（内置 N · 覆盖 O · 自定义 C · 禁用 D）`.

- [x] **Step 1: 写失败测试**
  - `TestStaticFingerprintDeduplicatesRepeatedMatches`：fixture CMS 一条 `pattern:"repeat-marker"`、confidence 0.5，文本重复 3 次；断言 `len(acc.matches)==1`、`acc.total==0.3`（当前为 3 和 0.9）。
  - `TestWebFingerprintCustomLibraryLifecycle`：temp `NewStore`、保存自定义 CMS `ctfprobe`（html 指纹 `CTF-FP-MARKER`、confidence 0.9），httptest 页面含 marker；`NewWebFingerprintTool("", store)` 运行后 rows 含 `cms_id=ctfprobe`、`source=custom`、`matched_fingerprints` 非空、stdout 含“自定义”；把 doc 的 Enabled 改 false 保存后重跑，不出现 `ctfprobe`。
  - 另断言结果 rows 的 `matched_fingerprints[0].type` 为 `static_string`。
- [x] **Step 2: 运行失败** — `go test ./internal/pentesttools/tools/pentest -run 'TestStaticFingerprintDeduplicatesRepeatedMatches|TestWebFingerprintCustomLibraryLifecycle' -count=1`，预期签名/字段不存在，且重复计分测试 3 vs 1。
- [x] **Step 3: 实现**
  - 删除 `embeddedFingerprintDB`/`fpDBOnce` 的本地 embed，改为 `fingerprints.LoadEmbedded()` 回退；用类型别名保持引擎代码/测试兼容。
  - `matchStaticStrings` 每个桶 `seen := map[int32]bool{}`，AC 命中 ID 去重后再 addMatch；正则每条只执行一次。
  - `webFingerprintRun(..., store *fingerprints.Store)`：`store.Snapshot()`/`Stats()`；无 store 用嵌入库。
  - 构建 rows 时附 `source := db.Sources[id]`（缺省 builtin）与 `matched_fingerprints`（从 `acc.matches` 生成）。
  - stdout 库信息使用 store.Stats；无 store 时显示内置库统计。
- [x] **Step 4: 运行通过** — 上述定向测试通过，再跑 `go test ./internal/pentesttools/tools/pentest -count=1`。
- [x] **Step 5: 提交** — `git add internal/pentesttools/tools/pentest && git commit -m "feat(web-fingerprint): use editable library and dedupe matches"`。

### Task 3: fingerprints REST API 与服务接线

**Files:**
- Create: `internal/pentesttools/service/fingerprints_api.go`
- Create: `internal/pentesttools/service/fingerprints_api_test.go`
- Modify: `internal/pentesttools/service/service.go`

**Interfaces:**
- Consumes: Task 1 `Store` methods, Task 2 `NewWebFingerprintTool`.
- Produces:
  - `Service.fingerprintStore *fingerprints.Store`
  - Routes: `GET /api/fingerprints`, `GET|PUT|DELETE /api/fingerprints/{id}`.
  - `PUT /api/fingerprints/{id}` body is `Document`; body id must equal URL id.
  - Error map: `ErrInvalidID`/`ErrInvalidDoc` → 400, `ErrNotFound` → 404, else 500.

- [x] **Step 1: 写失败测试** — `TestFingerprintsAPIListPagination`：登录 admin，`GET /api/fingerprints?page=2&page_size=10&q=wordpress` 返回 200，items 非空、page=2、page_size=10，且不返回全量；`GET /api/fingerprints/wordpress` 含 `fingerprints.static_strings`。
  `TestFingerprintsAPIEditReset`：PUT 修改 description/pattern → GET 看到；DELETE → reset=true；GET 恢复原值。
  `TestFingerprintsAPIErrors`：坏正则 PUT 400、未知 GET/DELETE 404、`a%2Fb` 400、body id 不匹配 400。
- [x] **Step 2: 运行失败** — `go test ./internal/pentesttools/service -run 'TestFingerprintsAPI' -count=1` → 404。
- [x] **Step 3: 实现**
  - `dicts_api.go` 相同模式：`json.Decoder` + 32MB limit、`writeJSON/writeErr`、错误映射。
  - List options from query，page_size 默认 50、上限 200；filter 校验未知值 400。
  - `service.New`：`fingerprints.NewStore(filepath.Join(cfg.DataDir,"fingerprints"))`，注入 `NewWebFingerprintTool(cfg.Proxy, fpStore)`；Service 保存字段。
  - Handler 注册四条路由。
- [x] **Step 4: 运行通过** — `go test ./internal/pentesttools/service -count=1` → `ok`。
- [x] **Step 5: 提交** — `git add internal/pentesttools/service && git commit -m "feat(pentest-api): expose fingerprint library management"`。

### Task 4: GUI 指纹管理器与结果详情

**Files:**
- Create: `frontend/src/lib/fingerprintTypes.ts`
- Create: `frontend/src/components/pentest/FingerprintManager.tsx`
- Create: `frontend/src/components/pentest/__tests__/fingerprintManager.test.tsx`
- Modify: `frontend/src/components/pentest/panels/WebFingerprintPanel.tsx`
- Modify: `frontend/src/components/pentest/panels/__tests__/webFingerprintPanel.test.tsx`

**Interfaces:**
- Consumes: REST endpoints Task 3.
- Produces:
  - TS types `FingerprintSummary`, `FingerprintDocument`, `FingerprintListResult`, `FingerprintCounts`.
  - API calls `listFingerprints(params)`, `getFingerprint(id)`, `saveFingerprint(doc)`, `deleteFingerprint(id)` on `/api/pentest-tools/fingerprints`.
  - `FingerprintManager({onClose,onChanged})` modal.
  - Panel: “管理指纹库”按钮；结果“详情”按钮展开 `matched_fingerprints`。

- [x] **Step 1: 写失败测试**
  - `fingerprintManager.test.tsx`：mock list `{items:[wordpress],total:1,counts...}` 与 detail；选择后显示静态指纹行；修改 `pattern` 和 `confidence` 后保存，PUT body 字段正确；恢复内置调用 DELETE；未知/坏请求显示错误。
  - 分页：第一次 list 返回 total=120，点击“下一页”后请求 `page=2`。
  - `webFingerprintPanel.test.tsx`：job data.row 含 `matched_fingerprints`，点击“详情”显示 `wp-content/`；点击“管理指纹库”打开管理器（mock list）。
- [x] **Step 2: 运行失败** — `cd frontend && npx vitest run src/components/pentest/__tests__/fingerprintManager.test.tsx src/components/pentest/panels/__tests__/webFingerprintPanel.test.tsx`。
- [x] **Step 3: 实现**
  - `FingerprintManager`：列表/搜索/来源筛选/每页 50；详情四标签页（静态/Hash/路径/漏洞），逐条增删改；confidence number 0–1；`is_regex` checkbox；状态码文本 `200,403` ↔ 数字数组；保存/恢复/删除/新建。
  - `WebFingerprintPanel`：加载字典类似的管理按钮；结果表加“详情”列，选中 CMS 后显示匹配明细表（type/score/detail）。
  - 保存/恢复后 `onChanged()` 刷新面板库统计。
- [x] **Step 4: 运行通过** — 定向 vitest、`npx tsc --noEmit`、`npm test -- --run`。
- [x] **Step 5: 提交** — `git add frontend/src && git commit -m "feat(pentest-gui): add fingerprint library manager and match details"`。

### Task 5: 文档、构建、冒烟

**Files:**
- Modify: `docs/pentest-tools.md`
- Modify: `docs/superpowers/plans/2026-11-26-web-fingerprint-editor.md`（勾选）
- Build: `build/bin/pentest-tools.exe`, `build/bin/CTF-PENTEST.exe`

- [x] **Step 1: 文档** — 指纹库路径/格式、覆盖/禁用/恢复、REST、GUI 操作、重复计分修复、13k 分页说明。
- [x] **Step 2: 构建** — `go build -o build/bin/pentest-tools.exe ./cmd/pentest-tools`；`wails build`（运行中的旧进程只会被重命名备份，不主动 kill）。
- [x] **Step 3: 冒烟** — 临时数据目录启动 sidecar；PUT 自定义 `smoke-fp`（唯一 marker），扫描本地 HTTP 页面命中；PUT `enabled:false` 后不命中；DELETE 后 404/不命中。检查 stdout 库统计和 `matched_fingerprints`。
- [x] **Step 4: 全量验证** — `go test ./... -count=1`（仅 `intercept` 既有失败）、`cd frontend && npm test -- --run && npx tsc --noEmit`、`git diff --check`。
- [x] **Step 5: 提交** — `git add docs build`（仅文档与计划；二进制不入库）→ `docs(web-fingerprint): document editable library`。

## Self-Review

- [x] 规格覆盖：存储/覆盖/禁用/恢复、四类编辑、REST、GUI、重复计分、详情展示、分页、文档构建均有任务。
- [x] 类型一致：`Document` 字段在 Task 1/3/4 使用同一 JSON 名称；`matched_fingerprints` 在 Task 2/4 一致。
- [x] Review Focus 每项都有对应测试（见各任务 Step 1）。
- [x] 测试不依赖真实网络；冒烟使用 localhost 临时目标。
