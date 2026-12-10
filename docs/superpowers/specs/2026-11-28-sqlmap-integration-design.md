# sqlmap 集成设计（2026-11-28）

## 背景与目标

用户要求把 sqlmap 集成进 CTF-PENTEST，提供图形化调用与便利的 tamper 选择。
本机当前没有 sqlmap；已确认：

- **安装方式**：下载官方 sqlmap 1.10 压缩包到 `build/bin/sqlmap/`，不提交 git；
  sidecar 自动发现；`--sqlmap-path` / `CTF_PENTEST_SQLMAP_PATH` 可覆盖。
- **功能范围**：首版覆盖 sqlmap 所有**非交互**能力；交互式 `--os-shell` /
  `--sql-shell` / `--os-pwn` 依赖持久 stdin 会话，作为后续专项；用 `--os-cmd` /
  `--sql-query` 替代。
- **tamper**：内置本机 sqlmap 1.10 的 70 个 tamper（master 分支为 85 个），按类别
  分组、可搜索、多选、提供常见 WAF/DBMS 预设组合，并允许自定义输入。

目标：`web.sqlmap` 工具（MCP `pentest_sqlmap`）在“Web 测试”分类下显示为已接入，
详情页提供专用 sqlmap 面板；后端通过外部 sqlmap 执行命令并流式输出。

## 工具与参数

- ID：`web.sqlmap`；分类 `web`（前端映射 `pentest.web`）；版本 `1.0.0`；
  超时 1800s；MCP `pentest_sqlmap`。
- 目标/请求：`url`（必填，用于范围校验）、`request`（原始 HTTP 请求，写入临时文件
  走 `-r`）、`data`、`method`、`param`、`cookie`、`headers`、`user_agent`、
  `random_agent`、`referer`、`proxy`、`use_proxy`。
- 注入选项：`level`(1-5)、`risk`(1-3)、`technique`(B/E/U/S/T/Q 多选)、`dbms`、
  `os`、`time_sec`、`union_cols`、`union_char`、`union_from`、`prefix`、`suffix`、
  `tamper`、`no_cast`、`no_escape`、`hex`、`parse_errors`、`smart`、`mobile`、
  `csrf_token`、`csrf_url`、`second_order`。
- 动作（`action`）：
  - 信息：`banner`、`current-db`、`current-user`、`is-dba`、`hostname`。
  - 枚举/导出：`dbs`、`tables`、`columns`、`dump`、`dump-all`、`search`、
    `users`、`passwords`、`privileges`、`roles`、`sql-query`。
  - 文件/OS：`file-read`、`file-write`、`os-cmd`。
  - 上下文：`db`、`table`、`columns`、`search`、`sql_query`、`file_read_path`、
    `file_write_path`、`file_dest`、`os_cmd`、`exclude_sysdbs`。
- 性能/会话：`threads`、`delay`、`timeout`、`retries`、`batch`(默认 true)、
  `flush_session`、`fresh_queries`、`extra_args`（原样追加，覆盖未显式暴露的
  sqlmap 选项）。

### 命令构建

- sqlmap 路径解析顺序：
  1. `--sqlmap-path` / `CTF_PENTEST_SQLMAP_PATH`；
  2. sidecar 可执行文件同目录的 `sqlmap/sqlmap.py`、`sqlmap/sqlmap.exe`、
     `sqlmap.py`；
  3. PATH 中的 `sqlmap`。
- `.py` 用 `python <sqlmap.py>`；目录取 `sqlmap.py`；可执行文件直接运行。
  找不到时返回中文提示（下载到 `build/bin/sqlmap/`、设置环境变量或 pip 安装）。
- 原始请求写到 `tc.WorkDir/sqlmap-request.txt`，用 `-r`；否则用 `-u`。
- 自动加 `--batch --disable-coloring --output-dir <workdir>/sqlmap-out`；
  `use_proxy` 且 sidecar 配置了代理时加 `--proxy`。
- action 映射：`--dbs/--tables/--columns/--dump/--dump-all/--search/--users/
  --passwords/--privileges/--roles/--current-db/--current-user/--is-dba/
  --banner/--hostname/--sql-query/--file-read/--file-write --file-dest/--os-cmd`。
- tamper：`--tamper=a,b,c`；technique：`--technique=BEU`。

### 输出

- stdout/stderr 通过 `tc.Stdout/tc.Stderr` 流式进入 JobConsole。
- 解析并写入 `data`：`found`、`dbms`、`injection_points`、`databases`、
  `current_db`、`current_user`、`is_dba`、`banner`、`output_tail`；
  `file-read` 成功后读取输出目录中最新文件内容（截断）放入 `file_content`。
- sqlmap 未安装/参数错误/非零退出保留原始 stderr，返回明确错误。

## 前端

- 新增 `frontend/src/lib/sqlmapTampers.ts`：本机 1.10 的 70 个 tamper 名称，中文说明，
  分组（空格/关键字/编码/WAF/DBMS/其他），预设组合（通用 WAF、MySQL、MSSQL、
  PostgreSQL、ModSecurity、绕过空格）；描述为本项目自写，不复制 GPL 代码。
- 新增 `frontend/src/components/pentest/panels/SQLMapPanel.tsx`：
  - 目标/请求、注入选项、动作、tamper、性能/高级参数五个区块；
  - tamper 搜索、分组多选、选中 chips、预设按钮、自定义名称；
  - 动作切换时按需显示 db/table/columns/search/sql_query/file/os 字段；
  - 显示即将执行的参数摘要（不展示 cookie 等敏感值）；
  - 运行/取消 + JobConsole + 结果摘要。
- `PentestToolDetailPage` 增加 `web.sqlmap` → `SQLMapPanel` 分支与测试。
- 目录：sqlmap 以已接入工具出现在“Web 测试”；删除原规划中的
  `pentest.web.sql-scanner`（已被真实 sqlmap 取代），其余 SQL 专项规划保留。

## 安装与配置

- 下载官方 `sqlmap 1.10` 压缩包并解压到 `build/bin/sqlmap/`（含 `sqlmap.py`、
  `tamper/`、LICENSE），不提交 git；`.gitignore` 增加 `build/bin/sqlmap/`。
- sidecar 自动发现该目录；桌面启动器把 `CTF_PENTEST_SQLMAP_PATH` 透传为
  `--sqlmap-path`（可选）。
- `service.New` 注册 `web.sqlmap`；工具总数 30 → 31；MCP 列表增加
  `pentest_sqlmap`。
- 文档补充安装步骤、路径覆盖、tamper 说明与授权提醒。

## 安全边界

- `url` 作为范围校验参数，沿用 sidecar allowed-targets 与 agent scope 检查。
- `file-write`、`os-cmd` 属于高风险动作，面板显示明确警告；仅授权目标使用。
- `cookie` 使用 `ParamPassword`，进入 job 参数时脱敏；原始请求/headers 可能含
  凭据，不写入 stdout。
- 不做交互式 shell，避免任务挂起与 stdin 会话复杂度。

## 验证

- Go：`sqlmap_test.go` 覆盖命令构建（URL/action/tamper/technique/request/proxy/
  extra_args）、缺失路径提示、输出解析；fake executor 覆盖 Run；service 测试
  工具数 31 与 MCP 名称；config 测试 `--sqlmap-path`。
- 前端：`sqlMapPanel.test.tsx` 覆盖表单、tamper 搜索/预设/多选、动作切换、
  提交参数与敏感值不展示；详情页分发测试。
- 安装冒烟：`python build/bin/sqlmap/sqlmap.py --version` 输出 1.10；不针对真实
  目标运行。
- 构建：sidecar 与桌面 exe 重建；`/api/tools` 含 `web.sqlmap`，MCP 含
  `pentest_sqlmap`。
