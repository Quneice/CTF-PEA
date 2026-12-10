# Web 指纹库编辑与识别优化设计

**日期：** 2026-11-26
**状态：** 待批准
**范围：** CTF-PENTEST 的 `web-fingerprint` 工具、sidecar 指纹存储、REST 与 GUI。

## 1. 目标

1. 内置指纹库保持只读、随包分发；用户可编辑并持久化。
2. 支持对内置 CMS 的静态字符串、文件 Hash、路径探测、关联漏洞做增删改，支持新增/删除自定义 CMS。
3. 内置 CMS 可禁用、可恢复内置；自定义 CMS 可删除。
4. 扫描结果可以展开查看命中了哪些具体指纹，而不只是 CMS 名称和数量。
5. 修复静态指纹重复出现时重复计分导致的误报。

## 2. 非目标

- 不做指纹库在线更新/远程同步。
- 不做 JSON 批量导入导出（本期不做，后续可加）。
- 不改 finger-plus 的评分权重和三类匹配模型。
- 不默认开启路径探测（仍由 `enable_path_probe` 控制，避免大量发包）。

## 3. 现状与问题

- 内置 `cms_fingerprints.json` v2.2：原始 13,467 个 CMS 中 1 个空 ID 条目不可管理，加载时丢弃，有效 13,466 个 CMS、28,856 条静态字符串、1,167 条文件 Hash、199 条路径指纹，约 11 MB，`go:embed`。
- `newFPEngine` 建索引约 122ms，扫描瓶颈在 HTTP 抓取，不在索引；本期不做索引缓存。
- **准确率缺陷：** Aho-Corasick 按出现位置返回命中，`matchStaticStrings` 未去重。同一条 `pattern` 在页面出现 N 次会计 N 次分。实测 confidence=0.5 的指纹出现 3 次得到 0.9 分（正确应为 0.3），普通页面容易被误判为 CMS。
- GUI 只显示 CMS/置信度/命中数，不能查看匹配详情，也没有指纹维护入口。

## 4. 方案选择

**A. 每次编辑保存完整 11MB 指纹库到用户文件**
- 优点：实现最简单。
- 缺点：文件巨大、保存慢、合并/回滚困难，13k CMS 中改一条要重写全库。
- 不采用。

**B. 内置库 + 按 CMS 的用户覆盖（采用）**
- 内置库只读；每个被编辑/新增的 CMS 写一个 `<cms_id>.json` 覆盖文件。
- 运行时把覆盖合并进内置库，生成不可变快照供扫描使用。
- 文件小、编辑快、恢复内置只需删文件。
- 缺点：需要维护合并与禁用语义。

**C. 只用用户库，不合并内置**
- 优点：实现简单。
- 缺点：用户会丢失 1.3 万内置指纹，不可接受。
- 不采用。

## 5. 数据模型与存储

新增包 `internal/pentesttools/fingerprints`：

```text
%APPDATA%/CTF-PENTEST-tools/fingerprints/<cms_id>.json
```

覆盖文件格式（`builtin`/`overridden` 等仅用于响应，不写盘）：

```json
{
  "schema_version": 1,
  "id": "wordpress",
  "enabled": true,
  "name": "WordPress",
  "category": "cms",
  "fingerprints": {
    "static_strings": [
      {"pattern": "wp-content/", "location": "html", "confidence": 0.6, "is_regex": false, "description": "..."}
    ],
    "file_hashes": [],
    "paths": []
  },
  "vulnerabilities": []
}
```

- 内置库仍嵌入 `cms_fingerprints.json`（随包只读）。
- 覆盖文件按 CMS ID 命名；ID 只允许 `[A-Za-z0-9._-]`，拒绝 `..`、路径分隔符、Windows 保留设备名，并拒绝大小写不敏感冲突。
- 合并规则：内置 CMS + 用户覆盖（同 ID）；自定义 ID 直接加入；`enabled:false` 的内置/自定义 CMS 不进入扫描快照。
- 恢复内置/删除自定义：删除覆盖文件。
- 扫描始终读取一份不可变快照；保存成功后原子替换快照，进行中的扫描不受影响。
- 用户覆盖文件原子写入，`Save/Delete` 串行化，避免磁盘与内存不一致。

## 6. 校验规则

- 名称必填、≤128；描述 ≤500；每个 CMS 指纹条目上限 5,000；漏洞条数上限 200。
- 静态字符串：`pattern` 非空、≤2,048；`location` 属于 `html/meta/body/header/cookie/url/path/js/css/banner/cert`；`confidence` 0–1；`is_regex=true` 时正则可编译。
- 文件 Hash：`path` 非空；`algorithm` 为 `murmurhash3` 或 `fofa`；hash 非空；confidence 0–1。
- 路径探测：`path` 非空；method 默认 GET；状态码 100–599；`response_pattern` 非空时必须可编译。
- 漏洞：ID/名称必填；severity 为 `critical/high/medium/low/info` 或空；引用数量与长度受限。
- 非法输入返回 400 并指出字段；未知 CMS 返回 404。

## 7. REST

- `GET /api/fingerprints?q=&page=1&page_size=50&filter=all|builtin|overridden|custom|disabled`
  - 返回 `{items,total,page,page_size,counts}`；`counts` 提供各来源数量。
  - `items[]`：`{id,name,category,builtin,overridden,enabled,static_count,hash_count,path_count,vuln_count,updated_at}`。
- `GET /api/fingerprints/{id}` → 完整文档（含 `builtin/overridden/enabled`）。
- `PUT /api/fingerprints/{id}` → 保存覆盖或自定义 CMS，返回规范化后的完整文档。
- `DELETE /api/fingerprints/{id}` → 删除自定义或恢复内置；返回 `{id,deleted,reset}`。
- 鉴权走现有 admin token；GUI 经 CTF-P `/api/pentest-tools/*` 代理。

## 8. 扫描集成与识别优化

- `NewWebFingerprintTool(proxyURL, stores ...*fingerprints.Store)`；无 store 时回退嵌入库（保持现有测试/独立使用）。
- `webFingerprintRun` 使用 store 快照；输出显示“指纹库: 内置+用户覆盖（内置 N + 自定义 M，禁用 K）”。
- **修复重复计分：** 每个桶内对 Aho-Corasick 命中的 pattern ID 去重，一条指纹在本次扫描中最多计一次分（与 Python 原版 `in` 语义一致）。
- `Data.rows` 增加 `matched_fingerprints`（类型、得分、详情、指纹内容），GUI 可展开查看；保留现有 `confidence/matches/vulnerabilities` 字段。
- 结果中的 `source` 标记：`builtin` / `overridden` / `custom`，便于判断命中来自哪份库。

## 9. GUI

**WebFingerprintPanel**
- 增加“管理指纹库”按钮，打开 `FingerprintManager`。
- 结果表增加“详情”：展开当前 CMS 的具体命中项（静态字符串/正则、Hash、路径、得分、来源）。
- 扫描参数保持现有表单字段。

**FingerprintManager**
- 列表视图：搜索 CMS 名称/ID、来源筛选、每页 50 条、13k 库不一次渲染；显示来源、启用状态、三类指纹数量。
- 编辑视图：
  - 基本信息：ID（自定义可编辑）、名称、分类、启用开关。
  - 四个标签页：静态字符串、文件 Hash、路径探测、关联漏洞；逐条增删改。
  - 保存、恢复内置、删除自定义、新建自定义。
- 保存前前端做必填/数值检查，后端做最终校验；错误显示具体字段。
- 关闭/保存后通知面板刷新库统计。

## 10. 测试

- Store：内置加载、覆盖保存/重载、禁用/恢复、自定义生命周期、非法 ID/正则/置信度。
- 引擎：重复 pattern 只计一次分；用户覆盖改变识别结果；禁用后不再命中。
- API：列表分页/搜索/筛选、详情、保存、恢复/删除、400/404。
- GUI：列表加载/筛选/分页、编辑保存 payload、恢复内置确认、结果详情展开。
- 构建 sidecar、Wails，冒烟：创建自定义 CMS（唯一 marker）→ 扫描命中 → 禁用 → 再扫描不命中 → 恢复删除。

## 11. 风险

- 13k 列表若一次返回全量会占内存；用服务端分页/搜索。
- 用户可写出无效正则；保存时编译校验，扫描端仍保留坏正则跳过的防御。
- 覆盖文件与内置 ID 大小写冲突在 Windows 会丢数据；沿用字典模块的 ID 冲突检查。
- 内核引擎快照不可变，保存期间正在跑的扫描使用旧快照，属于预期行为。
