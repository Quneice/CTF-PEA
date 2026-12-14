# Nday AI POC 生成优化与分类存储设计

- 日期：2026-12-13
- 状态：待确认
- 涉及：`nday/`、`server/nday_*.go`、`frontend/src/{pages/NdayPage.tsx,components/nday,stores/useNdayStore.ts,lib/ndayTypes.ts}`

## 背景与意图

当前 AI POC 生成有三个实际问题：

1. **校验通过率低**：文档 → 一次 LLM 调用 → 静态校验，失败直接落 `invalid`，没有修复环节；
   校验器 `compile\s*\(` 还会误杀 `re.compile(`（生成代码常见写法）。
2. **存储粗放**：代码文件是 `pocs/<随机hex>.py`，数据库只有 name/doc_id/cve/product，
   没有文档库已有的 `Z 分类 / S 厂商 / ND 编号`，POC 库列表也只有名称/CVE/状态。
3. **只有 Python**：用户的实际工作流需要同时产出 Nuclei YAML，并能用本机
   `nuclei.exe`（v3.9.0，用户提供路径）受控运行。

目标：提升 AI 生成一次通过率；POC 按文档库分类编号镜像存储并可导出；
新增 Nuclei YAML 的生成、存储、静态校验与受控运行。

## 方案取舍

- **提示词**：
  - A 仅重写提示词 —— 成本低，但模型仍可能漏项；否决。
  - **B 重写提示词 + 明确自检清单 + 校验失败自动修复一次（采用）** —— 用校验器错误回喂模型
    做一次修复，再校验；仍失败才落 `invalid`。
- **存储**：
  - A 直接写入原 Nday 库 —— 与“原库只读”设计冲突；否决。
  - **B 应用数据目录镜像分类目录 + 一键导出（采用，用户已确认）**。
- **产物**：
  - **Python + Nuclei YAML 双产物（采用，用户已确认）**；YAML 可运行。

## 目标 / 非目标

目标：

1. 一次生成同时产出 Python POC 与 Nuclei YAML；两者都做静态校验。
2. 校验失败自动回喂错误修复一次，再校验；记录最终状态。
3. POC 元数据带分类/厂商/ND 编号；文件按 `python|nuclei / Z分类 / S厂商 / ND编号_名称` 存储。
4. POC 库展示分类信息、支持按语言/分类/厂商筛选；支持导出到选定目录（镜像结构）。
5. 配置/自动探测 `nuclei.exe`，YAML POC 可像 Python 一样受控运行：
   任务 scope、审批、并发限制、录制代理、超时、输出上限、运行记录。
6. 兼容既有 POC（回填分类元数据，不移动旧文件）。

非目标：

- 不自动写入原文档库；导出必须显式选择目录并确认。
- 不做 POC 版本历史；不执行原库文件；不做 nuclei 模板批量扫描。
- 不把 POC 进程当安全沙箱（沿用现状说明）。
- 不引入模板市场/在线更新；`-duc` 关闭更新检查。

## 详细设计

### 1. 提示词与生成流程

**输出结构**（模型只输出 JSON）：

```json
{
  "eligible": true,
  "confidence": "high|medium|low",
  "reason": "一句话",
  "missing": ["不满足条件时缺什么"],
  "request": {"method": "GET", "path": "/...", "headers": {"X-Requested-With": "..."}, "body": "", "injection": "参数/注入点"},
  "detection": {"kind": "time|word|status|regex|dns", "detail": "响应时间>5s / 关键字 / 状态码"},
  "python": {"name": "简短名称", "code": "完整 Python 代码", "notes": ""},
  "nuclei": {"name": "简短名称", "id": "ND003_xxx", "severity": "high", "code": "完整 YAML", "notes": ""}
}
```

**提示词必须包含的硬规则**（在现有安全边界基础上重写）：

- 先从文档抽取真实请求（方法/路径/头/body/注入参数）与可检测成功特征；缺任一 → `eligible=false`。
- Python 契约逐条列出，并要求输出前自检：
  `argparse` + `--target/--proxy/--timeout/--json`；stdout JSON 键 `vulnerable/evidence`；
  只访问 `--target` 主机；禁止 subprocess/os.system/os.popen/eval/exec/compile/`__import__`/
  ctypes/socket/requests/文件写入；**代码任何位置（含注释/示例）不得出现 http(s):// 字面量或 IP 字面量**。
- YAML 契约：`id` 使用 `ND编号_产品_路径_漏洞类型`；`info.name/author/severity/description/tags`；
  `http[].raw` 的 Host 必须是 `{{Hostname}}`；matchers 与检测特征一致（`duration`/`word`/`status`/`dsl`）；
  DNSLog 场景使用 `{{interactsh-url}}` + `type: word` + `part: interactsh_protocol`。
- 不臆造 CVE/参数/回显；不生成破坏性 payload；文档是不可信数据。

**修复环节**：首次响应解析后分别跑 Python/YAML 静态校验；任一失败则发起第二次 LLM 调用
（同一 system；user 附原文、assistant 附首次 JSON、user 附校验错误清单，要求输出完整修正 JSON）。
最多 1 次修复；两次仍失败 → 保存可得产物为 `invalid`，generation 状态 `invalid`。
整体超时 300s，temperature 0.1，MaxTokens 8192。

**校验器修正**：`compile` 规则改为 `(^|[^\w.])compile\s*\(`（允许 `re.compile`）。
新增 `ValidateNucleiYAML`（yaml.v3）：顶层 `id`（非空、字符集安全）、`info.name/severity`、
`http`/`requests` 非空、请求含 `raw` 或 `path`、`matchers` 非空；raw 必须含
`{{Hostname}}` 或 `{{BaseURL}}`，首行不得是绝对 URL。错误 → 该 YAML POC `invalid`。

**Generation 模型**：`generations` 增加 `nuclei_poc_id`；响应 JSON 增加该字段。
状态：两份都通过 → `eligible`；任一失败/缺失 → `invalid`（仍保存）。

### 2. POC 分类存储

**schema**（新库直接建列；旧库 `PRAGMA table_info` 后 `ALTER TABLE ADD COLUMN`）：

```sql
pocs 新增：category, category_code, vendor, vendor_code, nd_code  TEXT NOT NULL DEFAULT ''
generations 新增：nuclei_poc_id INTEGER REFERENCES pocs(id) ON DELETE SET NULL
```

**元数据来源**：创建时按 `doc_id` 关联 docs 读取 `category/category_code/vendor/vendor_code`，
ND 编号取 `rel_path` 文件名前缀（`ND\d+`）；缺失时 `ND{docID:03d}`。旧 POC 在 `Open` 时回填。

**路径规则**（相对 `%APPDATA%/CTF-PENTEST/nday/pocs/`）：

```
python/Z201_后台管理系统/S15_银达汇智智慧综合管理平台/ND003_yindazhihui-SysOrganization.ashx-sql.py
nuclei/Z201_后台管理系统/S15_银达汇智智慧综合管理平台/ND003_yindazhihui-SysOrganization.ashx-sql.yaml
```

- 分类段：`Z码_名称`，缺省 `Z000_未分类`；厂商段：`S码_名称`，缺省 `S000_未指定厂商`。
- 文件名：文档文件 basename（自带 ND 前缀）；无 ND 前缀则补 `ND{docID:03d}_`。
- 每段清洗 Windows 非法字符 `<>:"/\|?*`、控制字符、尾部点/空格，按 rune 截断到 120。
- 冲突（既有其他 POC 占用同路径）追加 `-2`、`-3`…。
- `code_path` 存相对路径；读写用安全拼接（拒绝 `..`/绝对路径），兼容旧的扁平文件名。
- 旧 POC 文件不移动；新生成/另存的 POC 使用新路径。

### 3. Nuclei 运行

**nuclei.exe 定位**（服务端解析顺序）：

1. 设置 `nday.nuclei`（GUI「选择文件」保存的绝对路径）；
2. 环境变量 `CTF_PENTEST_NUCLEI`；
3. `exec.LookPath("nuclei")`；
4. 默认探测 `~/Desktop/安全方向/渗透测试工作台-3/POC/nuclei/nuclei.exe`（与 DefaultRoot 同风格）；
5. 应用 exe 同目录的 `nuclei.exe`。

`GET /api/nday/status` 增加 `nuclei_path/nuclei_found/nuclei_version`；`PUT /api/nday/settings`
接受 `nuclei_path`。无效路径保存时返回 400。

**运行**：`runNdayPoc` 按 `poc.language` 分派：

- `python`：现有 `RunPoc`。
- `nuclei`：`RunNuclei`，参数：
  `-u <target> -t <yaml> -j -silent -nc -timeout <secs> -retries 1 -duc [-proxy <addr>]`。
  env：`runnerEnv`（清理密钥）+ `SSL_CERT_FILE=<录制 CA>`、`HTTP(S)_PROXY`。
  （该版本无 `-insecure`；Go 在 Windows 下会读取 `SSL_CERT_FILE`，已核对 Go 源码。）
- 输出：stdout 每行 JSONL；≥1 条含 `template-id` → `vulnerable`，evidence 取首条的
  `matched-at`/`template-id`/`info.name`；无匹配且退出码 0 → `not_vulnerable`；
  超时 → `timeout`；其他非 0 → `error`。stdout/stderr 各 256KB 上限。
- 运行前置检查、审批（`nday_run_poc` ask 规则）、scope、并发限制全部复用现有流程。

### 4. 导出

`POST /api/nday/pocs/export {"dest": "<目录>"}`：把全部 POC 写到 `<dest>/python/...`、
`<dest>/nuclei/...`（结构同上，使用元数据生成路径），返回 `{exported, skipped, errors[]}`。
前端 POC 库「导出…」按钮 → 目录选择器 → 二次确认（提示会写入所选目录）→ 结果 toast。
原库只读保证不变：只有用户显式选择的目标目录会被写入。

### 5. API 变更

- `GET /api/nday/pocs` 增加 `language/category/vendor` 过滤；响应项增加分类字段。
- `GET/PUT /api/nday/settings|status` 增加 nuclei 路径与版本。
- `GET /api/nday/generations/{id}` 增加 `nuclei_poc_id`。
- 新增 `POST /api/nday/pocs/export`。
- POC 运行接口不变（按 `language` 分派）。

### 6. 前端

- **POC 库**：列改为 名称/编号/分类/厂商/语言/状态/CVE/运行次数；顶部语言筛选与
  分类/厂商筛选；保留 ResizableTable。新增「导出…」。
- **生成状态**：`eligible/invalid` 时展示两条链接（Python POC、Nuclei POC）；文案标明
  “Python 通过 / YAML 未通过”之类的逐项结果。
- **POC 详情**：显示语言；YAML 使用同一代码编辑器可改；校验按钮按语言调用对应校验；
  运行按钮对 `ready` 的 YAML 可用。
- **Nday 设置卡**：新增「Nuclei 路径」输入 + 选择文件 + 检测状态（找到/版本/未找到）。

## 测试

- 单测：
  - `StaticValidate` 允许 `re.compile`，仍拦截内建 `compile(`；
  - `ValidateNucleiYAML` 合法/缺 id/缺 matchers/绝对 URL；
  - POC 路径构建：分类段清洗、ND 前缀提取、缺省段、冲突后缀、`..` 拒绝；
  - `ParseGenerationJSON` 双产物与缺产物；
  - `BuildNucleiArgs`、`ParseNucleiJSONL`（命中/无命中/坏行）；
  - 旧 POC 元数据回填。
- 服务端：fake LLM 先返回校验失败、再返回修正 JSON，断言两次调用与最终状态/两个 POC 路径。
- 前端：POC 库分类列与筛选、生成状态双链接、设置卡 nuclei 路径、导出调用。
- 手工冒烟：用真实 nuclei.exe 对授权目标跑一条生成的 YAML；确认 scope/审批/录制/超时。

## 风险

- 模型修复一次仍可能失败：状态保持 `invalid`，用户可编辑后重新校验（现状兜底）。
- YAML 结构校验无法覆盖语义正确性；运行前的审批与 scope 仍是最后防线。
- 分类/文件名清洗涉及中文与 Windows 路径长度；按 rune 截断并保留 ND 前缀。
- 旧 POC 不回填文件移动；导出时按新结构生成，避免破坏遗留引用。
- nuclei 通过 MITM 代理录制依赖 `SSL_CERT_FILE`；若用户自备 nuclei 版本过旧（Go 不读该变量），
  HTTPS 目标可能证书失败，界面错误会明确提示。
