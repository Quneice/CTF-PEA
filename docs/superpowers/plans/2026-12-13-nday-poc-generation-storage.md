# Nday AI POC 生成优化与分类存储 Implementation Plan

**Goal:** 提升 AI 生成 POC 的静态校验通过率，按文档库分类编号镜像存储 POC，并支持 Nuclei YAML 的生成、存储与受控运行。

**Architecture:** 重写生成提示词并在校验失败时回喂错误自动修复一次；一次产出 Python + Nuclei YAML 两份产物分别入库。POC 库新增分类/厂商/ND 编号元数据，文件落到 `pocs/<语言>/<Z分类>/<S厂商>/<ND编号_名称>`，原库只读、通过导出 API 镜像写出。运行器按 `pocs.language` 分派 Python / nuclei.exe，两者共用 scope、审批、并发、录制代理与输出上限。

**Tech Stack:** Go 1.x + modernc SQLite + gopkg.in/yaml.v3；React 18 + TypeScript + Vitest；Nuclei v3.9.0（用户提供 `C:\Users\HP\Desktop\安全方向\渗透测试工作台-3\POC\nuclei\nuclei.exe`）。

**Spec:** `docs/superpowers/specs/2026-12-13-nday-poc-generation-storage-design.md`

## Global Constraints

- 不执行 `git add` / `git commit`（用户未要求；工作树有多会话并行改动）。
- 原 Nday 文档库**只读**：只有用户显式选择目录的导出操作可以写入外部目录。
- 不改动历史 POC 文件位置；旧数据只回填元数据。`code_path` 必须拒绝绝对路径与 `..`。
- 不整文件 `gofmt -w` 旧文件（仓库存在大量历史未格式化文件，避免 diff 噪音）；新文件按 gofmt 风格书写。
- Nuclei 版本 v3.9.0，无 `-insecure`；代理录制依赖 `SSL_CERT_FILE`。
- API JSON 字段保持 snake_case；POC `language` 取值 `python` / `nuclei`。
- 生成整体超时 300s，temperature 0.1，MaxTokens 8192；自动修复最多 1 次。

## Review Focus

- YAML 结构校验对 `http`/`requests` 两种写法与复杂 matchers 的兼容 → Task 1 覆盖两种写法和缺字段。
- 路径清洗/Windows 非法字符/超长段/路径穿越 → Task 2 覆盖中文、`..`、非法字符、冲突后缀。
- 生成修复循环第二次仍失败/解析失败时的兜底 → Task 4 覆盖“先坏后好”和“两次都坏”。
- Nuclei JSONL 含非 JSON 日志行、空输出、命中字段缺失 → Task 5 覆盖。
- 运行分派时 nuclei 路径缺失/语言未知 → Task 6 覆盖。
- 旧 POC 元数据回填与导出目录结构 → Task 2、Task 7 覆盖。
- 前端生成状态展示两份产物、POC 库筛选/导出 → Task 8、Task 9 覆盖。

---

### Task 1: 校验器修正与 Nuclei YAML 校验

**Files:**
- Modify: `nday/validate.go`
- Test: `nday/validate_test.go`
- Modify: `go.mod` / `go.sum`（`gopkg.in/yaml.v3` 由 indirect 升为 direct，`go mod tidy`）

**Interfaces:**
- Produces: `func ValidateNucleiYAML(code string) ValidationResult`
- `StaticValidate` 的 compile 规则改为 `(^|[^\w.])compile\s*\(`（允许 `re.compile`，仍拦截内建 `compile(`）。

**校验规则（实现于 `ValidateNucleiYAML`）：**
- yaml.v3 解析失败 → 错误“YAML 解析失败”。
- 顶层 `id` 非空且匹配 `^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$`。
- `info.name` 非空；`info.severity` ∈ `info|low|medium|high|critical|unknown`。
- `http` 或 `requests` 非空；每个请求至少含 `raw` 或 `path`。
- 请求 `matchers` 非空。
- `raw` 文本必须包含 `{{Hostname}}` 或 `{{BaseURL}}`；首行不得是绝对 `http(s)://` URL（正则 `(?m)^\s*(?:GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS)\s+https?://`）。

- [ ] **Step 1: 写失败测试** — 在 `nday/validate_test.go` 增加：
  - `TestStaticValidateAllowsReCompile`：`validPocFixture + "\nimport re\nRE = re.compile(r\"x\")\n"` → `v.OK == true`。
  - `TestStaticValidateRejectsBuiltinCompile`：代码含 `compile("x", "<s>", "exec")` → 错误列表包含“禁止使用 compile”。
  - `TestValidateNucleiYAMLAccept`：含 `id/info/http.raw({{Hostname}})/matchers` 的模板 → `OK`。
  - `TestValidateNucleiYAMLAcceptsRequestsKey`：用 `requests:` 而非 `http:` → `OK`。
  - `TestValidateNucleiYAMLRejects`：缺 id、缺 matchers、raw 无 `{{Hostname}}`、raw 首行 `GET http://x/ HTTP/1.1` 分别 `OK == false` 且错误信息可辨识。
- [ ] **Step 2: 运行确认失败** — `go test ./nday -run 'TestStaticValidateAllowsReCompile|TestValidateNucleiYAML' -count=1`，预期 `ValidateNucleiYAML` 未定义/断言失败。
- [ ] **Step 3: 实现** — `validate.go` 增加 yaml.v3 结构与 `ValidateNucleiYAML`；修改 compile 正则；`go mod tidy` 后确认 `gopkg.in/yaml.v3` 不再是 `// indirect`。
- [ ] **Step 4: 运行确认通过** — 同命令，预期全部 PASS。
- [ ] **Step 5: 包级回归** — `go test ./nday -count=1`，预期 PASS。

---

### Task 2: POC 分类元数据、路径与迁移

**Files:**
- Modify: `nday/schema.sql`
- Modify: `nday/nday.go`
- Modify: `nday/poc.go`
- Create: `nday/poc_path.go`
- Test: `nday/poc_path_test.go`（新）、`nday/poc_test.go`（改）
- Update call sites for the new `CreatePoc` signature: `nday/poc_run_test.go`、
  `server/nday_poc_api_test.go`、`server/nday_run_test.go`（`server/nday_generate.go` 在 Task 4 更新）。

**Interfaces:**
- Produces:
  ```go
  const (
      PocLanguagePython = "python"
      PocLanguageNuclei = "nuclei"
  )
  type Poc struct { /* 既有字段 */; Language, Category, CategoryCode, Vendor, VendorCode, NDCode string }
  type PocFilter struct { DocID int64; CVE, Product, Status, Category, Vendor, Language string; Page, PageSize int }
  func BuildPocRelPath(doc *Doc, language string) string
  func sanitizePocSegment(s string) string
  func SafePocPath(pocsDir, rel string) (string, error)
  func (s *Store) CreatePoc(docID int64, name, code, source, cve, product, language string, v ValidationResult) (*Poc, error)
  ```
- `CreatePoc` 通过 `docID` 读取 docs 分类字段；`language` 非法时返回错误；扩展名 `.py` / `.yaml`。
- schema：`pocs` 增 `category/category_code/vendor/vendor_code/nd_code`；`generations` 增 `nuclei_poc_id`。
- `nday.Open` 在 schema 后执行 `ensureNdayColumns`（`PRAGMA table_info` + `ALTER TABLE`）并回填旧 POC 元数据。
- 路径：`<language>/<Z码_名称|Z000_未分类>/<S码_名称|S000_未指定厂商>/<ND前缀_doc文件名|ND{docID:03d}_slug>.<ext>`；冲突追加 `-2/-3`；每段清洗 `<>:"/\|?*`、控制字符、尾部点/空格，rune 截断 120。
- `GetPoc/UpdatePoc` 改用 `SafePocPath` 读取/写入（兼容旧扁平文件名）。

- [ ] **Step 1: 写失败测试** — `poc_path_test.go`：
  - `TestBuildPocRelPathPython`：doc `Category=后台管理系统, CategoryCode=Z201, Vendor=银达汇智智慧综合管理平台, VendorCode=S15, RelPath=Z201_后台管理系统/S15_银达汇智智慧综合管理平台/ND003_yindazhihui-SysOrganization.ashx-sql.md` → `python/Z201_后台管理系统/S15_银达汇智智慧综合管理平台/ND003_yindazhihui-SysOrganization.ashx-sql.py`。
  - `TestBuildPocRelPathDefaults`：空分类/厂商、RelPath `misc/no-nd.md` → `python/Z000_未分类/S000_未指定厂商/ND007_no-nd.py`（docID=7）。
  - `TestBuildPocRelPathManual`：`doc == nil`（手工 POC）→ `python/Z000_未分类/S000_未指定厂商/<清洗后的名称>-<6位随机>.py`。
  - `TestSanitizePocSegment`：`a<b>c:d"e/f\g|h?i*` → 去除非法字符；`..`、尾点/空格被清理。
  - `TestSafePocPathRejectsTraversal`：`SafePocPath(dir, "../x.py")` 与绝对路径 → 错误；`python/a/b.py` → `dir/python/a/b.py`。
  - `poc_test.go` 更新 `seedDoc` 为带分类 rel_path；`TestCreatePocWritesFileAndHash` 断言 `CodePath` 前缀与 `.py`；新增 `TestCreatePocNucleiLanguage`（`.yaml`）；新增 `TestCreatePocPathCollisionAppendsSuffix`（同一 doc 两次创建 → 第二个 `-2.py`）。
  - `TestOpenMigratesLegacyPocsColumns`：先用 `database/sql` 建旧版 `pocs`/`generations` 表并插入一行，再 `nday.Open`，断言新列存在且旧行分类被回填（先插入对应 docs 行）。
- [ ] **Step 2: 运行确认失败** — `go test ./nday -run 'TestBuildPocRelPath|TestSanitizePocSegment|TestSafePocPath|TestCreatePoc|TestOpenMigrates' -count=1`，预期编译/断言失败。
- [ ] **Step 3: 实现** — schema 列、迁移/回填、`poc_path.go`、`Poc`/`PocFilter`/`CreatePoc/GetPoc/UpdatePoc/ListPocs` 更新。
- [ ] **Step 4: 运行确认通过** — 同上，预期 PASS。
- [ ] **Step 5: 包级回归** — `go test ./nday -count=1`。

---

### Task 3: 生成提示词、双产物解析与 Generation 模型

**Files:**
- Modify: `nday/generate.go`
- Modify: `nday/generation.go`
- Test: `nday/generate_test.go`

**Interfaces:**
- Produces:
  ```go
  type NucleiDraft struct {
      Name, ID, Severity, Code, Notes string
  }
  type GenerationResult struct {
      Eligible bool; Confidence, Reason string; Missing []string
      Request *RequestSpec; Detection *DetectionSpec
      Python *PocDraft; Nuclei *NucleiDraft
  }
  func RepairInstruction(pythonErrors, yamlErrors []string) string
  type Generation struct { /* 既有 */; NucleiPocID *int64 `json:"nuclei_poc_id,omitempty"` }
  func (s *Store) UpdateGeneration(id int64, status, missing, reason, errText string, pocID, nucleiPocID *int64) error
  ```
- JSON 输出键：`request`（method/path/headers/body/injection）、`detection`（kind/detail）、`python`（name/code/notes）、`nuclei`（name/id/severity/code/notes）。
- `ParseGenerationJSON`：eligible 时 python.code 与 nuclei.code 至少一个存在；两个都缺 → 错误；单个缺失返回该字段为 nil（交给服务端修复）。
- 提示词重写：保留安全边界与可生成条件；加入请求/检测抽取要求、Python/YAML 契约、逐条自检、禁止 URL/IP 字面量（含注释）、YAML id/severity/matchers/`{{Hostname}}` 规则。

- [ ] **Step 1: 写失败测试** — `nday/generate_test.go`：
  - `TestParseGenerationJSONDualArtifacts`：含 python+nuclei 的 JSON → 两字段非空、`Nuclei.ID` 正确。
  - `TestParseGenerationJSONMissingNucleiAllowsRepair`：只有 python → `Nuclei == nil` 且无错误。
  - `TestParseGenerationJSONEligibleWithoutCodeFails`：eligible 但两者都缺 → 错误。
  - `TestGenerationPromptMentionsDualContract`：`GenerationPrompt` 返回的 system 同时包含 `{{Hostname}}` 与 `--target`；user 包含 `<<<DOC>>>`。
  - `TestRepairInstructionListsErrors`：`RepairInstruction([]string{"缺少 --target"}, []string{"缺少 matchers"})` 同时包含两段错误与“完整 JSON”。
- [ ] **Step 2: 运行确认失败** — `go test ./nday -run 'TestParseGenerationJSON|TestGenerationPrompt|TestRepairInstruction' -count=1`。
- [ ] **Step 3: 实现** — 重写 `generationSystemPrompt` 与解析结构；`Generation`/`UpdateGeneration` 增加 nuclei id。
- [ ] **Step 4: 运行确认通过** — 同命令。
- [ ] **Step 5: 包级回归** — `go test ./nday -count=1`。

---

### Task 4: 服务端双产物生成与自动修复

**Files:**
- Modify: `server/nday_generate.go`
- Test: `server/nday_generate_test.go`

**Interfaces:**
- Consumes: `ndaylib.GenerationPrompt`、`ndaylib.ParseGenerationJSON`、`ndaylib.RepairInstruction`、`ndaylib.StaticValidate`、`ndaylib.ValidateNucleiYAML`、`Store.CreatePoc(..., language, v)`、`Store.UpdateGeneration(..., nucleiPocID)`。
- 流程：首次调用 → 解析 → 校验两份 → 任一失败则第二次调用（`Messages`: user 原文、assistant 首次原文、user 修复指令）→ 解析成功则采用第二次结果（解析失败保留第一次）→ 校验 → 分别创建 POC（存在的产物都保存）→ 状态 `eligible`（两份都 OK）或 `invalid`。
- 超时 300s、temperature 0.1、MaxTokens 8192 不变。

- [ ] **Step 1: 写失败测试** — 更新 `server/nday_generate_test.go`：
  - `generationJSON` 改为新结构（request/detection/python/nuclei），Nuclei fixture 合法。
  - 新增 `sequenceLLMProvider`（返回两次不同文本，`calls` 计数）。
  - `TestNdayGenerationEligibleCreatesTwoPocs`：断言 `gen.PocID` 与 `gen.NucleiPocID` 非空；两个 POC 的 `Language`、`Status==ready`、`CodePath` 前缀 `python/` 与 `nuclei/`、分类字段正确。
  - `TestNdayGenerationRepairsInvalidDraft`：第一次 Python 含 `import subprocess`、YAML 缺 matchers；第二次合法 → 状态 eligible、provider 调用 2 次、两个 POC ready。
  - `TestNdayGenerationStillInvalidAfterRepair`：两次都坏 → 状态 invalid、两个 POC `invalid`、调用 2 次。
  - 既有 ineligible/requires-provider/API 用例适配新 JSON。
- [ ] **Step 2: 运行确认失败** — `go test ./server -run 'TestNdayGeneration' -count=1`。
- [ ] **Step 3: 实现** — 修 `runNdayGeneration`；`fail`/状态写入改双 ID；保存两份 POC。
- [ ] **Step 4: 运行确认通过** — 同命令。
- [ ] **Step 5: 服务端相关回归** — `go test ./server -run 'TestNday' -count=1`（已知 flake 按基线）。

---

### Task 5: Nuclei 运行器

**Files:**
- Create: `nday/nuclei.go`
- Test: `nday/nuclei_test.go`

**Interfaces:**
- Produces:
  ```go
  type NucleiRunRequest struct {
      PocPath, Target, NucleiPath, ProxyAddr, CACert string
      Timeout time.Duration
  }
  type NucleiMatch struct {
      TemplateID, Name, Severity, MatchedAt, MatcherName string
  }
  func BuildNucleiArgs(templatePath, target string, timeout time.Duration, proxy string) []string
  func ParseNucleiJSONL(stdout string) []NucleiMatch
  func RunNuclei(ctx context.Context, req NucleiRunRequest) (RunResult, error)
  ```
- `BuildNucleiArgs`：`-u <target> -t <template> -j -silent -nc -timeout <secs> -retries 1 -duc`，`proxy != ""` 时追加 `-proxy <proxy>`；timeout 默认 30s、上限 120s。
- `RunNuclei`：`exec.CommandContext`、临时工作目录、`runnerEnv(proxy, ca)`、stdout/stderr 各 256KB；退出正常且 `ParseNucleiJSONL` 有命中 → `RunVulnerable`，evidence 取首条的 `MatchedAt + TemplateID + Name`；无命中 → `RunNotVulnerable`；超时 → `RunTimeout`；其他非 0 → `RunError`。

- [ ] **Step 1: 写失败测试** — `nday/nuclei_test.go`：
  - `TestBuildNucleiArgs`：无代理/带代理两种，断言参数顺序与 `-duc`。
  - `TestParseNucleiJSONL`：两条 JSON 命中 + 一行 `[INF] log` + 空行 → 2 条；坏 JSON 行跳过；`template-id` 缺失的行跳过。
  - `TestParseNucleiJSONLEmpty` → 0 条。
- [ ] **Step 2: 运行确认失败** — `go test ./nday -run 'TestBuildNucleiArgs|TestParseNucleiJSONL' -count=1`。
- [ ] **Step 3: 实现** — `nuclei.go`（复用 `cappedBuffer`/`runnerEnv`）。
- [ ] **Step 4: 运行确认通过** — 同命令。
- [ ] **Step 5: 包级回归** — `go test ./nday -count=1`。

---

### Task 6: Nuclei 路径探测、设置项与运行分派

**Files:**
- Modify: `nday/nuclei.go`（探测/版本）
- Modify: `server/nday.go`（status 字段）
- Modify: `server/nday_api.go`（settings 读写）
- Modify: `server/nday_run.go`（按 language 分派）
- Test: `nday/nuclei_test.go`、`server/nday_test.go`、`server/nday_run_test.go`

**Interfaces:**
- `func ResolveNucleiPath(saved string) string`：saved → `CTF_PENTEST_NUCLEI` → `exec.LookPath("nuclei")` → 默认路径 `~/Desktop/安全方向/渗透测试工作台-3/POC/nuclei/nuclei.exe` → 应用 exe 同目录 `nuclei.exe`；都不存在返回 `""`。
- `func NucleiVersion(path string) string`：执行 `path -version`，5s 超时，提取 `Nuclei Engine Version: vX`。
- status JSON 增加 `nuclei_path`、`nuclei_found`、`nuclei_version`；settings PUT 接受 `nuclei_path`（非空时必须为存在的文件）。
- `runNdayPoc`：`python` 走现有；`nuclei` 走 `RunNuclei`（无需 Python；PocPath 用 `SafePocPath`；无 nuclei 路径时报“未检测到 nuclei，可在 Nday 设置中指定”）；未知语言报错。
- 目标/scope/审批/并发/运行记录逻辑不变。

- [ ] **Step 1: 写失败测试**：
  - `server/nday_test.go`：`GET /api/nday/settings` 响应含 `nuclei_found`；`PUT` 保存 `nuclei_path` 后 status 返回该路径；无效路径 → 400。
  - `server/nday_run_test.go`：创建 `language=nuclei` 的 POC（`CreatePoc(..., PocLanguageNuclei, ...)`），运行接口在未配置 nuclei 时返回“未检测到 nuclei”；`language=python` 既有用例保持通过。
  - `nday/nuclei_test.go`：`ResolveNucleiPath` 环境变量探测（`t.Setenv` + 临时文件）优先于默认路径。
- [ ] **Step 2: 运行确认失败** — `go test ./server -run 'TestNdaySettings|TestNdayRun' -count=1` 与 `go test ./nday -run TestResolveNucleiPath -count=1`。
- [ ] **Step 3: 实现** — 探测/版本、status/settings、`runNdayPoc` 分派。
- [ ] **Step 4: 运行确认通过** — 同命令。
- [ ] **Step 5: 回归** — `go test ./server -run 'TestNday' -count=1`（按既有 flake 基线）。

---

### Task 7: POC 导出

**Files:**
- Create: `nday/export.go`
- Modify: `server/nday_poc_api.go`
- Test: `nday/export_test.go`、`server/nday_poc_api_test.go`

**Interfaces:**
- Produces:
  ```go
  type ExportResult struct { Exported int; Errors []string }
  func (s *Store) ExportPocs(dest string) (ExportResult, error)
  ```
- 导出路径：`<dest>/python/<Z段>/<S段>/<ND编号_文件名>.py` 与 `<dest>/nuclei/...yaml`；目录自动创建；单个 POC 失败记入 `Errors` 不中断。
- 无 doc 的旧 POC 用 `ND{id:03d}_<清洗后的 name>` 兜底；路径冲突追加 `-2`。
- API：`POST /api/nday/pocs/export {"dest": "..."}` → `ExportResult`；空 dest / 创建目录失败 → 400/500。

- [ ] **Step 1: 写失败测试**：
  - `nday/export_test.go`：seed doc + 两个 POC（python/nuclei），`ExportPocs(tempDir)` 后断言两文件存在、内容一致、`Exported==2`；再次导出同名不覆盖已存在文件时追加后缀。
  - `server/nday_poc_api_test.go`：POST export 到临时目录返回 200 且文件存在；dest 为空 → 400。
- [ ] **Step 2: 运行确认失败** — `go test ./nday -run TestExportPocs -count=1`。
- [ ] **Step 3: 实现** — 导出逻辑与 API。
- [ ] **Step 4: 运行确认通过** — 同命令与 `go test ./server -run 'TestNdayPocExport' -count=1`。

---

### Task 8: 前端类型、store、设置卡与页面接线

**Files:**
- Modify: `frontend/src/lib/ndayTypes.ts`
- Modify: `frontend/src/stores/useNdayStore.ts`
- Modify: `frontend/src/components/nday/NdaySettingsCard.tsx`
- Modify: `frontend/src/pages/NdayPage.tsx`
- Modify: `app.go`（新增 Wails 文件选择器绑定 `SelectFile(title, defaultDir string)`，使用 `runtime.OpenFileDialog`，过滤 `*.exe`）
- Test: `frontend/src/pages/__tests__/ndayPage.test.tsx`

**Interfaces:**
- `NdayPoc` 增加 `category/category_code/vendor/vendor_code/nd_code/language`；`NdayGeneration` 增加 `nuclei_poc_id?`；`NdayStatus` 增加 `nuclei_path?/nuclei_found?/nuclei_version?`。
- store 增加 `saveNucleiPath(path: string)`、`exportPocs(dest: string)`；`loadPocs` 支持 `language/category/vendor` 过滤参数。
- 设置卡增加「Nuclei 路径」输入 + 「选择文件」（调用 `window.go?.main?.App?.SelectFile`；jsdom/浏览器环境下无绑定时退化为手动输入）+ 状态展示（版本/未找到）。`wails build` 会重新生成 `frontend/wailsjs` 绑定。

- [ ] **Step 1: 写失败测试** — `ndayPage.test.tsx`：设置卡展示 `nuclei_found`；输入 nuclei 路径点保存 → `PUT /api/nday/settings` body 含 `nuclei_path`。
- [ ] **Step 2: 运行确认失败** — `npx vitest run src/pages/__tests__/ndayPage.test.tsx`。
- [ ] **Step 3: 实现** 类型、store、设置卡、页面接线。
- [ ] **Step 4: 运行确认通过** — 同命令 + `npx tsc --noEmit`。

---

### Task 9: 前端 POC 库/详情/生成状态

**Files:**
- Modify: `frontend/src/components/nday/PocLibraryPanel.tsx`
- Modify: `frontend/src/components/nday/PocDetailCard.tsx`
- Modify: `frontend/src/components/nday/NdayDocWorkspace.tsx`
- Test: `frontend/src/pages/__tests__/ndayPocPage.test.tsx`、`ndayPocRun.test.tsx`

**行为：**
- POC 库列：名称/编号/分类/厂商/语言/状态/CVE/运行次数；顶部语言筛选 + 分类/厂商筛选；「导出…」按钮调用 `exportPocs` 并 toast 结果。
- 生成状态：`eligible/invalid` 时显示 Python 与 Nuclei 两个 POC 链接；文案区分两者校验结果。
- POC 详情：显示语言；YAML 代码可编辑、校验调用同一接口；`ready` 的 YAML 可运行。
- 运行按钮对两种语言一致；运行结果展示沿用现状。

- [ ] **Step 1: 写失败测试**：
  - `ndayPocPage.test.tsx`：列表渲染分类/编号/语言列；语言筛选触发带 `language=nuclei` 的请求。
  - `ndayPocRun.test.tsx`：`language=nuclei` 的 POC 详情显示“Nuclei”且运行按钮可用。
  - `ndayPage.test.tsx`：generation 含 `nuclei_poc_id` 时渲染两个“打开 POC”链接。
- [ ] **Step 2: 运行确认失败** — `npx vitest run src/pages/__tests__/ndayPage.test.tsx src/pages/__tests__/ndayPocPage.test.tsx src/pages/__tests__/ndayPocRun.test.tsx`。
- [ ] **Step 3: 实现** 三个组件。
- [ ] **Step 4: 运行确认通过** — 同命令 + `npx tsc --noEmit`。
- [ ] **Step 5: 前端全量** — `npx vitest run`，按既有 flake 基线比对。

---

### Task 10: 全量验证与重新打包

**Files:** 无源码改动。

- [ ] **Step 1: Go 全量相关包** — `go test ./nday ./server -count=1`；`server task_admission` 等已知 flake 按基线核对，新增失败必须修复。
- [ ] **Step 2: 前端全量 + 构建** — `cd frontend && npx vitest run && npx tsc --noEmit && npm run build`。
- [ ] **Step 3: 重新打包 exe** — 仓库根 `wails build`；若 `build/bin/CTF-PENTEST.exe` 正在运行先按时间戳备份再构建；验证 `build/bin/CTF-PENTEST.exe` 时间戳更新。
- [ ] **Step 4: 冒烟说明** — 在 Nday 设置中确认 nuclei 路径识别（v3.9.0）；对授权目标运行一条生成的 YAML，确认 scope/审批/录制/结果落库。
