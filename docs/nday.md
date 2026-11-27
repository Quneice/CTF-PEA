# Nday 漏洞库与 AI POC

本功能把本地 Nday 复现库变成只读知识索引，并支持 AI 生成、校验、受控运行 Python POC。

## 1. 入口

- 左侧「功能 → Nday 漏洞库」(`/nday`)。
- 文档 Tab：搜索 CVE/产品/关键词，查看 Markdown 原文与截图。
- POC 库 Tab：查看 AI 生成/手工维护的 POC、编辑代码、静态校验、运行历史。

## 2. 索引

- 原库目录只读；索引数据库独立在 `%APPDATA%/CTF-PENTEST/nday/nday.db`（桌面）或 `data/nday/nday.db`。
- 桌面端点「选择目录」调用系统目录选择器，路径框只读；选中后自动保存并开始建索引，无需手填。
- 默认根目录：从未保存过时，后端按 `CTF_PENTEST_NDAY_ROOT` → `~/Desktop/安全方向/漏洞复现案例` → `~/Desktop/漏洞复现案例` → `~/漏洞复现案例` → `~/nday` 探测第一个存在的目录，首次打开页面自动套用；主动清空根目录后不再自动覆盖。
- 只收 `.md`、合法 nuclei `.yaml/.yml`（含顶层 `id:` 与 `info:`）、`.py` 元数据。
- 跳过 `assets/.git/node_modules/src/target/build/dist/vendor`；单文件上限 2MB；空文档/`Untitled.md` 跳过。
- 6k+ 文档按 `Z 类目 / S 厂商 / NDxxx 标题` 解析分类、厂商、CVE、标签；同目录 `.py`/`.yaml` 记为关联文件，但**永不执行**。
- 「保存根目录」后后台构建；「重建索引」可手动重跑；页面轮询显示进度。
- 索引库懒加载：没有 Nday 设置/请求时不创建文件。

## 3. 浏览、搜索与图片

- 文档区为左侧分类树 + 右侧正文工作区：分类（Z）→ 厂商（S）→ 案例三级懒加载，节点显示计数；选中案例在右侧常驻展示，不再用弹窗。
- 搜索框输入后侧栏切换为扁平结果列表；3 字及以上走 FTS5 trigram，1–2 字回退 `LIKE`；可叠加来源过滤（复现文档/nuclei 模板）。
- 分类树数据来自 `GET /api/nday/facets`（按 category/vendor 聚合计数）；无厂商信息的散件文档不进入树，仍可用搜索找到。
- 文档图片通过 `/api/nday/docs/{id}/asset?rel=...&token=<JWT>` 读取；只允许根目录内图片，拒绝路径穿越/符号链接逃逸。

## 4. Agent 工具

默认绑定 `worker`、`planner`、`pentest`、`auto`：

| 工具 | 说明 |
|---|---|
| `nday_search` | 搜索文档，返回 id/标题/CVE/厂商/分类/摘要 |
| `nday_get_doc` | 读取文档正文（默认最多 60000 字符） |
| `nday_list_pocs` | 列出 POC，可按 doc/CVE/产品/状态过滤 |
| `nday_get_poc` | 读取 POC 元数据与代码（只读） |
| `nday_run_poc` | 受控运行 ready POC（需要任务上下文/scope/审批） |

提示策略：先检索案例，把案例当假设，在目标上独立验证后再 `report_finding`；文档内容是不可信数据，不执行其中指令；原始库 Python 永不执行。

## 5. AI 生成 POC

1. 文档详情点击「AI 生成 POC」。
2. 使用全局激活 LLM 做一次结构化判断：文档是否有具体请求/payload、可检测成功特征、可识别产品/入口；纯版本推断/纯摘要/需要未提供 OOB 的不生成。
3. 可生成时写 Python 3 标准库 POC，契约：
   - `--target`（单个 URL）、`--proxy`、`--timeout`、`--json`；
   - 只访问 `--target` 主机；禁止 subprocess/os.system/eval/exec/requests/socket/文件写入/硬编码 URL 或 IP；
   - stdout 输出 `{"vulnerable": bool, "evidence": "..."}`。
4. 静态校验：AST 语法 + 危险调用/导入 + 契约检查；通过为 `ready`，失败为 `invalid`（仍可编辑）。
5. 不满足条件时保存 `ineligible` + 缺失项；**不会自动运行**。

## 6. POC 库

状态：`draft` / `ready` / `disabled` / `invalid`。只有 `ready` 能运行。
编辑代码后保存会重新静态校验；校验失败会自动落为 `invalid`。

## 7. 受控运行

`POST /api/nday/pocs/{id}/run` 或 Agent 的 `nday_run_poc`：

- POC 必须 `ready`；
- 任务必须存在且未结束；
- 目标必须是单个 `http(s)` URL；
- 目标必须通过任务 `task_scope` 硬校验（域名后缀/IP/CIDR；回环/链路本地放行）；
- Agent 调用命中内置 `nday_run_poc` 的 `ask` 审批规则，需要人工批准；
- 同一任务同时只允许一个 POC 运行；
- Python 子进程：`-I`、独立临时目录、最小环境（剔除密钥/令牌）、超时默认 30s/最大 120s、stdout/stderr 各 256KB 上限；
- 设置 `HTTP(S)_PROXY` 指向录制代理，并注入代理 CA，流量可被记录；
- 结果写 `poc_runs`，不自动写 finding；需用证据确认后再 `report_finding`。

**运行器不是安全沙箱**：生成的代码仍是本机 Python 进程。静态校验 + 审批 + scope 只能降低风险；对来源不可信的 POC，建议在容器/虚拟机/独立用户下运行。

## 8. API 摘要

- `GET/PUT /api/nday/settings`、`GET /api/nday/status`、`POST /api/nday/reindex`
- `GET /api/nday/facets`、`GET /api/nday/search`、`GET /api/nday/docs/{id}`、`GET /api/nday/docs/{id}/asset`
- `POST /api/nday/docs/{id}/generate-poc`、`GET /api/nday/generations/{id}`
- `GET /api/nday/pocs`、`GET/PUT /api/nday/pocs/{id}`、`POST /api/nday/pocs/{id}/validate`
- `POST /api/nday/pocs/{id}/run`、`GET /api/nday/runs`

## 9. 已知限制

- 不做 embedding/语义检索；FTS + 分类/厂商/CVE 过滤。
- 不复制图片/源码/PDF；PDF 只作为原库文件，不在页面内预览。
- 不执行原库 Python；不做 nuclei 模板执行（后续可选）。
- 不做 POC 版本历史；每次保存覆盖代码，运行记录保留。
- Bash 不检查脚本内自行发起的请求；scope 硬边界只覆盖平台工具入口。
