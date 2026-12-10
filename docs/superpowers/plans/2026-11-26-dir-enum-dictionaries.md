# dir-enum 字典管理与标注实施计划

**Goal:** 把 CTF-NET 的目录字典内置到 sidecar，提供可选择、可增删改、可按路径备注的字典，并在扫描结果和 GUI 中显示备注。

**Architecture:** 新增 `internal/pentesttools/dicts` 包：内置 JSON 字典通过 `go:embed` 打包；运行时读取 `%APPDATA%/CTF-PENTEST-tools/dicts` 的用户覆盖文件，内置字典可直接编辑/恢复。dir-enum 增加 `dict_id`，从字典条目携带 `note/tags` 进入命中结果。REST `/api/dicts` 提供只读/编辑接口，GUI 提供选择器和带搜索/分页的字典编辑器。

**Tech Stack:** Go 1.26、`go:embed`、JSON、React 18、Vitest。

## Global Constraints

- 字典格式：`{id,name,description,entries:[{path,note,tags}]}`；路径相对目标根，不带前导 `/`。
- 内置字典来自 `CTF-NET/wordlists/dir/*.txt`，保留原始顺序并去空行/注释；内置 `builtin` 为当前小字典。
- 内置字典不可真正删除；“删除”表示恢复内置版本；自定义字典可删除。
- 用户覆盖写 `data-dir/dicts/<id>.json`，原子写入；ID 只允许 `[a-zA-Z0-9._-]`。
- 扫描优先级：`wordlist` 文本 > `dict_id` 字典 > builtin 小字典。
- 备注不改变请求路径；命中行/Data 增加 `note`、`tags`；stdout 显示备注。
- 前端大字典不能一次渲染数万行：编辑器搜索 + 最多显示 200 行。
- 目标白名单、取消、超时、通配符排除保持现有行为。

## Review Focus

- 字典 ID/路径的路径穿越安全；Save/Get/Delete/Reset 对内置和自定义的行为。测试：`TestStore...`。
- 大 JSON 读取/保存不破坏原顺序；备注/标签持久化。测试：`TestDirEnumDictionaryNotes`、`TestStoreSaveReload`。
- 扫描时备注只随命中的确切路径出现，扩展名派生条目不误带备注。测试：`TestDirEnumNotesWithExtensions`。
- GUI 选择字典后提交 `dict_id`，编辑后重新扫描立即生效；刷新/切工具不丢状态。
- 字典编辑器只渲染分页结果，避免 48k 行卡死。

---

### Task 1: 字典包与内置数据

**Files:**
- Create: `internal/pentesttools/dicts/dicts.go`
- Create: `internal/pentesttools/dicts/dicts_test.go`
- Create data: `internal/pentesttools/dicts/data/*.json`
- Script (not committed): Python conversion from CTF-NET txt.

- [x] 写失败测试：List 包含至少 14 个内置字典；Get("builtin") 返回词条；Save 覆盖后 Get 返回备注；Delete 内置恢复原版；非法 ID 拒绝。
- [x] 生成 JSON 数据（含 `builtin` 的少量初始备注），实现 embed + 用户覆盖 Store（内存缓存 + 原子写）。
- [x] 测试通过后提交。

### Task 2: dir-enum 携带字典备注

- [x] 先加失败测试：`dict_id` 选择字典；命中行 Data `note/tags`；扩展名派生路径不继承错误备注；未知 dict_id 报错。
- [x] 参数增加 `dict_id`（默认 `builtin`）；`NewDirEnumTool(proxyURL, store...)` 可选注入；扫描 job 项由字符串改为带 path/note/tags 的结构。
- [x] stdout 命中行追加 `[备注: ...]`；Data rows 增加字段；字典描述显示名称。
- [x] 通过后提交。

### Task 3: 字典 REST API

**Files:** `internal/pentesttools/service/dicts_api.go` + tests; service wiring; proxy already covers `/api/*`.

- [x] 先写测试：GET list/detail；PUT 修改备注；DELETE 内置恢复；未知 404；非法 ID 400。
- [x] 实现 `GET /api/dicts`、`GET /api/dicts/{id}`、`PUT /api/dicts/{id}`、`DELETE /api/dicts/{id}`。
- [x] service.New 创建 Store 并注入 dir-enum。
- [x] 通过后提交。

### Task 4: GUI 选择器与编辑器

**Files:** `frontend/src/lib/dictionaryTypes.ts`, `frontend/src/components/pentest/DictionaryManager.tsx`, modify `DirEnumPanel.tsx`, tests.

- [x] 先写失败测试：面板加载字典列表、选择后 onRun 带 dict_id；命中表显示备注；编辑器可改备注并保存。
- [x] DirEnumPanel 改为定制表单（target/dict/wordlist/extensions/threads/status/timeout），管理按钮打开编辑器。
- [x] DictionaryManager：列表/搜索/分页 200 行/新增/删除项/修改 path,note,tags/保存/恢复内置/新建自定义。
- [x] 命中表增加备注列，备注用醒目样式。
- [x] 通过后提交。

### Task 5: 文档、构建、冒烟

- [x] 文档说明字典格式、内置字典 ID、REST API、GUI 操作。
- [x] 构建 sidecar/Wails；定向全量测试；sidecar 冒烟选择一个大字典并验证备注回显。
- [x] `git diff --check`，提交。

## Self-Review

- 不再有“上传字典”依赖；文本 `wordlist` 保留兼容。
- 内置字典编辑不会污染仓库文件，用户覆盖在数据目录；删除可恢复。
- 48k 行字典性能：后端扫描不变（仍是 O(n)），前端编辑分页。
