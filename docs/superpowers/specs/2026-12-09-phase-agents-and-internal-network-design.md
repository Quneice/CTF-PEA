# 阶段智能体与内网资产模型设计

- 日期：2026-12-09
- 状态：方案已确认（方案 A），待实施
- 分支：`asset-enrichment-import`（HEAD `b9e156a`）
- 备份：`C:\Users\HP\Desktop\CTF-PENTEST-backups\20261209-233718\repo-full.tar.gz`
- 相关文档：`docs/superpowers/specs/2026-11-25-pentest-tools-mcp-design.md`、`docs/pentest-tools.md`

---

## 1. 背景与问题

当前平台的任务执行是 `goals → planner → worker 池` 三段式：planner 生成意图（intent），
N 个 worker 领取意图、执行、把 fact/asset/finding 写回探索图。所有 worker 共用同一个
`worker` agent key，因而共用同一套提示词、技能可见性、工具绑定和模型配置。

这带来两个问题：

1. **上下文压力**：`desktop/skills` 下有 118 个技能包，单个 worker 无法全部读入；
   把全领域知识塞进一个 agent 既超出上下文，也让模型容易在错误的领域里空转。
2. **越权倾向**：同一个 agent 既能侦察、又能利用、又能横向。多轮运行后，模型可能
   在没有阶段前置条件的情况下直接做高危动作。

同时，现有资产模型面向“公网资产树”，内网场景下不足：

- 资产只有 `root_domain/ip/subdomain/app/service/endpoint` 树，没有网络分段/安全域实体；
  `zone` 是按 IP 是否私有临时计算的，无法表达 DMZ、办公网、生产区、域控区。
- 没有隧道/跳板/反向代理实体。利用阶段建立的 socks/端口转发/FRP 反代无法被后续
  阶段发现和复用。
- 拓扑图只有包含关系（endpoint→service→domain/ip），没有“A 经跳板可达 B 段”的
  可达性边。
- 流量录制只有全局上游代理，无法按目标或隧道分流；走内网隧道的 HTTP 流量会丢证据。

现有基础设施已经具备大部分能力：每个 agent 已有独立的提示词（`agent_prompts`）、
工具绑定（`tools.agents`）、技能可见性（`agent_skill_visibility`）、MCP 可见性
（`agent_visibility`）和 LLM 配置（`agents.llm_profile_id`）；`desktop/skills` 按
agent 加载；`pentest.tunnel.frp` 已经能部署 FRP 反向代理。因此本设计主要是“把已有
能力按阶段编排起来”，而不是重写引擎。

---

## 2. 目标、非目标与反目标

### 2.1 目标

- 新增 6 个阶段智能体：信息收集、漏洞测试、漏洞利用、权限提升、横向移动、痕迹清理。
- 每个阶段智能体只看到本领域的技能包和工具，拥有独立提示词和可选独立模型。
- planner 给每条 intent 打阶段标签，引擎按标签路由到对应 worker；旧 intent 和旧
  worker 保持兼容。
- 阶段前置条件：利用必须有已确认漏洞/事实，提权/横向必须有有效访问或跳板，清理
  必须经人工批准。
- 内网资产模型：网络分段、跳板/隧道、主机访问状态、可达路径；配套读写工具。
- 拓扑图展示安全域、跳板和可达关系；资产抽屉显示所属段、经哪个跳板、访问状态。
- 所有迁移幂等、可回滚；用户已有提示词/技能/工具开关不被覆盖。

### 2.2 非目标

- 不实现固定六阶段流水线（方案 B）；阶段由 planner 动态调度，允许回退和迭代。
- 不做 OS 级沙箱或全量 Bash 命令白名单；agent 级工具/技能隔离 + 阶段前置条件 +
  审计是本期边界。
- 不做“录制代理按目标自动路由到隧道”（二期）。
- 不新增 `assets.type` 枚举值；分段/跳板/访问状态用独立表，避免 SQLite CHECK 约束
  和现有 upsert 管线的大改。
- 不实现目标日志清理、时间戳伪造等反取证能力；清理只回收本平台/本次测试自己产生
  的痕迹。这是安全边界，不是可配置项。

### 2.3 反目标（明确禁止）

- planner 不得创建 `cleanup` 阶段的 intent；清理只能由主 agent/人显式发起。
- 任何阶段都不得在工具绑定之外“借用”其他阶段工具；缺省只能回落到通用 `worker`。
- 不在没有真实触发证据时上报 finding；阶段隔离不能替代证据纪律。
- 不在未授权目标上执行任何阶段动作；现有 scope/intercept 机制继续生效。

---

## 3. 方案选择

| 方案 | 内容 | 取舍 |
|---|---|---|
| **A. 阶段化 worker + planner 打标路由（选中）** | 保留现有 planner→worker 引擎；新增 6 个 worker agent；intent 带 `phase`；引擎按 phase 选 worker；每个 agent 独立提示词/技能/工具/模型 | 复用现有调度、依赖门禁、写回协议；动态、可回退；改动集中在 worker 参数化、路由、播种和资产层 |
| B. 固定六阶段流水线 | 任务状态机按阶段推进，每阶段独立会话 + 人工确认 | 边界最清晰，但僵硬；利用后常需回头补侦察；要重写引擎和 UI |
| C. 单 worker 运行时加载阶段技能 | worker 按 intent 文本动态加载技能 | 改动最小，但上下文/工具不隔离，不满足“每个智能体”的目标 |

选 A。阶段是**路由标签**，不是硬状态机；真正的顺序由现有 `depends_on` 保证。
阶段前置条件负责阻止越权跳步，人工仍可通过主 agent 注入/纠偏。

---

## 4. 阶段智能体设计

### 4.1 Agent 定义

在 `db/db.go` 的 `builtinAgents` 中新增 6 行（`role=worker`，`builtin=true`）：

| key | 名称 | interactive_shell | 默认 run_seconds | 职责 |
|---|---|---|---|---|
| `recon` | 信息收集 | false | 1200 | 外部资产、指纹、入口、参数、子域、端口；只登记资产/事实 |
| `vuln_test` | 漏洞测试 | false | 1800 | 验证漏洞可触发性；只上报有真实触发证据的 finding |
| `exploit` | 漏洞利用 | true | 1800 | 在已确认漏洞/事实上获取访问；登记 host_access、pivot |
| `privesc` | 权限提升 | true | 1200 | 在已有访问上提权；更新 host_access 权限级别 |
| `lateral` | 横向移动 | true | 1800 | 经 pivot 发现/访问内网；登记新段、新 pivot、路径 |
| `cleanup` | 痕迹清理 | false | 600 | 关闭 pivot、删除自己上传的文件/临时账号、恢复配置 |

默认工具/技能绑定见 §4.5 / §4.6。模型配置默认留空，跟随任务 LLM 链；用户可在
Agent 管理页为每个阶段单独绑定模型（例如侦察用便宜模型、利用用强模型）。

### 4.2 Intent 阶段字段

- intent payload 增加 `"phase"` 字符串字段，取值：
  `recon | vuln_test | exploit | privesc | lateral | cleanup`。
- 空值表示旧 intent，路由到通用 `worker`。
- `add_intent` 的顶层和批量 item schema 增加 `phase`：
  - 枚举校验；非法值直接报错，不静默降级。
  - `addOneIntent` 把 phase 写进 payload。
- planner 的系统提示词追加**代码注入**的阶段调度指南（`phaseRoutingGuidance`），
  不走 `agent_prompts`，这样老库中用户已编辑的 planner 提示词也能立即获得新能力，
  且不会被覆盖。
- planner 的 `ToolSet` 禁止 `cleanup`：`add_intent` 在 planner 上下文收到
  `phase="cleanup"` 时返回错误，提示“清理阶段需由主 agent/人显式发起”。
- 主 agent（`mainagent`）和 Auto 可以创建任意阶段 intent；人工可通过对话页直接
  发起清理。

阶段调度指南的核心规则（写进 planner 提示词）：

- 外部未知面 → `recon`；单点验证/复现 → `vuln_test`。
- 只有锚定已确认 finding 或 observed fact 的 intent 才能标 `exploit`。
- 已有 active host_access 才能标 `privesc`；已有 active pivot/access 才能标 `lateral`。
- 阶段不是单向流水线：利用后可以再开 `recon`（内网信息收集），横向后可以再开
  `vuln_test`；用 `depends_on` 表达真实依赖。
- 不把“同一件事”拆成两个阶段；阶段标签只决定谁来执行、看哪套知识/工具。

### 4.3 Worker 参数化

`agent/worker.go` 当前固定使用 `"worker"`：

- `AugmentTools(ctx, "worker", base)`
- `workerSystem(...)` → `renderSystem("worker", workerDefaultTmpl, ...)`
- `wrapupSettlement("worker", ...)`

改造：

1. `Worker` 增加 `agentKey string` 字段，默认 `"worker"`。
2. 新增 `NewPhaseWorker(...)` 或在 `NewWorker` 后调用 `SetAgentKey(key)`。
3. `workerSystem(agentKey, ...)`：
   - 用 `renderSystem(agentKey, phaseDefaultTmpl(agentKey), vars)`；
   - 没有对应内置模板时回落到 `workerDefaultTmpl`。
4. `AugmentTools(ctx, w.agentKey, base)`，让技能/MCP/工具绑定按阶段生效。
5. 收尾词 `wrapupSettlement(w.agentKey, ...)`；Agent 管理页可为每个阶段配置
   wrapup prompt。
6. `agentMaxTurns(phase)` / `agentRunSeconds(phase)` / `webSearchFor(phase)` 全部
   使用阶段 key。
7. `taskLLMRuntime.agentKey = phase`，从而 `agents.llm_profile_id` 的阶段绑定和任务
   LLM 链都按阶段解析。
8. 活动展示：`name` 由引擎传入，建议显示为 `<phase>#<slot>`（如 `exploit#2`）；
   transcript session 仍按 intent id，不受影响。

通用 `worker` 保留为 fallback，提示词/工具/技能不变。

### 4.4 引擎路由与前置条件

#### 路由

`server/engine.go` 当前的 `workerLoop` 先解析 worker、再 `claimNext`。改为：

1. `claimNext(t, name)` 先领取 intent。
2. 新增 `Engine.workerResolveIntent func(t *Task, slot WorkerSlot, intent *db.Node) (*agent.Worker, error)`，
   由 server 在启动时接线。
3. 未固定 profile 的 slot：server 从 `taskAgentBundle` 取 `phaseWorkers[phase]`，没有
   则用通用 `wk`。
4. 固定 profile 的 slot（worker pool）：按 `(profileID, phase)` 缓存一个 pinned phase
   worker；没有则用 pinned 通用 worker。
5. 阶段 agent 不存在/被禁用：
   - `phase_agents_strict=false`（默认）：回落到通用 `worker`，并 emit 一条
     `phase_fallback` 活动。
   - `phase_agents_strict=true`：intent 标记 blocked，原因写明“阶段 agent 未启用”，
     emit `phase_blocked`。
6. 阶段 worker 构建失败（模型/工具装配错误）：按同样的 fallback/strict 规则处理。

#### 前置条件

执行前调用 `checkPhasePreconditions(t, intent)`；失败时 `BlockIntent` + 活动记录，
不执行。开关 `phase_preconditions_enabled` 默认 true。

| phase | 前置条件 |
|---|---|
| `recon` / `vuln_test` | 无额外条件 |
| `exploit` | intent 的 `parent_ids` 中至少有一个 `kind=finding`，或一个 `confidence=observed` 的 fact；否则 blocked |
| `privesc` | 本任务存在 status=active 的 `host_access`，且其 asset 属于 intent 的 `asset_ids`（intent 未带 asset_ids 时放宽为“本任务任一 active access”）；或前置 intent 的 phase=exploit 且已 done |
| `lateral` | 本任务存在 status=active 的 `pivot` 或 `host_access`；否则 blocked |
| `cleanup` | intent 必须由主 agent/人创建（payload `origin=human`），且任务设置 `cleanup_approved=true`；否则 blocked |

`cleanup_approved` 通过任务设置/主 agent 工具写入；默认 false。清理阶段不继承
`exploit` 的工具集，只保留关闭 pivot、清理产物所需的最小集。

### 4.5 工具绑定

工具分三类：

1. **代码内置领域工具**（`tools.agents` 绑定）：`record_fact`、`insert_assets`、
   `report_finding`、`list_findings`、`list_assets`、`node_detail`、
   `search_all_worker_traces`、`get_worker_trace`、`get_recon_results`、
   `record_intelligence`，以及本期新增的网络工具（§6）。
2. **Pentest Tools MCP**（sidecar）：`pentest_*`，按 MCP 工具级可见性绑定（§4.6）。
3. **SDK 默认工具**：Read/Write/Edit/LS/Bash/Sleep；`interactive_shell` 决定是否
   注入 `shell_open/shell_send`。Bash 仍对所有阶段可用（本期不做命令白名单）。

默认绑定矩阵：

| 工具 | recon | vuln_test | exploit | privesc | lateral | cleanup |
|---|:---:|:---:|:---:|:---:|:---:|:---:|
| `record_fact` | ✅ | ✅ | ✅ | ✅ | ✅ | ✅ |
| `insert_assets` / `list_assets` | ✅ | ✅ | ✅ | ✅ | ✅ | ✅ |
| `list_findings` / `node_detail` | ✅ | ✅ | ✅ | ✅ | ✅ | ✅ |
| `report_finding` | — | ✅ | ✅ | ✅ | ✅ | — |
| `record_intelligence` | — | — | ✅ | ✅ | ✅ | — |
| `search_all_worker_traces` / `get_worker_trace` | ✅ | ✅ | ✅ | ✅ | ✅ | ✅ |
| `get_recon_results` | ✅ | ✅ | ✅ | ✅ | ✅ | — |
| `register_network_segment` | ✅ | — | — | — | ✅ | — |
| `register_pivot` | — | — | ✅ | — | ✅ | — |
| `close_pivot` | — | — | — | — | ✅ | ✅ |
| `upsert_host_access` | — | — | ✅ | ✅ | ✅ | ✅ |
| `list_network_map` | ✅ | ✅ | ✅ | ✅ | ✅ | ✅ |
| `link_network_path` | — | — | — | — | ✅ | — |

`cleanup` 保留 `upsert_host_access` 是为了把 access 标记为 closed/lost；保留
`insert_assets` 是为了更新资产状态，不新增探测。

### 4.6 技能与 MCP 工具隔离

#### 技能

在 `db` 层新增阶段技能映射（一次性播种，`ON CONFLICT DO NOTHING`，用户后续开关
不被覆盖）。代表性映射：

- `recon`：`recon-and-methodology`、`recon-for-sec`、`attack-surface-mapping`、
  `api-recon`、`api-recon-and-docs`、`subdomain-takeover`、`network-protocol-attacks`、
  `insecure-source-code-management`、`traffic-analysis-pcap`。
- `vuln_test`：`injection-checking`、`sqli-sql-injection`、`xss-cross-site-scripting`、
  `ssrf-server-side-request-forgery`、`xxe-xml-external-entity`、
  `ssti-server-side-template-injection`、`cmdi-command-injection`、`nosql-injection`、
  `path-traversal-lfi`、`upload-insecure-files`、`file-access-vuln`、`auth-sec`、
  `authbypass-authentication-flaws`、`api-sec`、`api-auth-and-jwt-abuse`、
  `api-authorization-and-bola`、`idor-broken-object-authorization`、
  `jwt-oauth-token-attacks`、`oauth-oidc-misconfiguration`、
  `saml-sso-assertion-attacks`、`cors-cross-origin-misconfiguration`、
  `csrf-cross-site-request-forgery`、`clickjacking`、`business-logic-vuln`、
  `business-logic-vulnerabilities`、`race-condition`、`request-smuggling`、
  `http-parameter-pollution`、`http-host-header-attacks`、`crlf-injection`、
  `open-redirect`、`web-cache-deception`、`prototype-pollution`、
  `prototype-pollution-advanced`、`graphql-and-hidden-parameters`、`websocket-security`、
  `xslt-injection`、`email-header-injection`、`csv-formula-injection`、
  `dependency-confusion`、`waf-bypass-techniques`、`ghost-bits-cast-attack`、
  `401-403-bypass-techniques`、`dangling-markup-injection`、`csp-bypass-advanced`、
  `dns-rebinding-attacks`、`deserialization-insecure`、`expression-language-injection`。
- `exploit`：`reverse-shell-techniques`、`deserialization-insecure`、`jndi-injection`、
  `expression-language-injection`、`arbitrary-write-to-rce`、`format-string-exploitation`、
  `stack-overflow-and-rop`、`heap-exploitation`、`kernel-exploitation`、
  `browser-exploitation-v8`、`binary-protection-bypass`、`container-escape-techniques`、
  `sandbox-escape-techniques`、`upload-insecure-files`、`cmdi-command-injection`、
  `ssrf-server-side-request-forgery`。
- `privesc`：`linux-privilege-escalation`、`windows-privilege-escalation`、
  `linux-security-bypass`、`windows-av-evasion`、`kernel-exploitation`、
  `container-escape-techniques`、`active-directory-certificate-services`、
  `active-directory-kerberos-attacks`、`active-directory-acl-abuse`、
  `macos-security-bypass`。
- `lateral`：`linux-lateral-movement`、`windows-lateral-movement`、
  `tunneling-and-pivoting`、`ntlm-relay-coercion`、`active-directory-acl-abuse`、
  `active-directory-kerberos-attacks`、`kubernetes-pentesting`、
  `network-protocol-attacks`、`reverse-shell-techniques`。
- `cleanup`：新增 `pentest-cleanup` 技能（见 §8），只包含“回收自己产物”的流程。

技能可跨阶段共享（如 `deserialization-insecure` 同时给测试和利用）；可见性是集合，
不要求互斥。

#### Pentest Tools MCP 工具级可见性

`agent_visibility` 表已有 `mcp_tool_name` 列，但当前 `wireAgentAugment` 只按 server
级可见性过滤，完全没有使用该列。本期补齐：

- DB 新增 `AgentVisibleMCPTools(agentID, serverID)` 和
  `SetAgentMCPToolVisibility(agentID, serverID, toolNames []string)`。
- `wireAgentAugment` 组装 `serverTools` 时：
  - 若该 agent 对该 server 有非空 `mcp_tool_name` 行 → 只暴露这些工具；
  - 若只有空名行 → 暴露全部工具（保持旧行为）；
  - 若两者都有 → 并集（显式工具名 + 全部）。
- `EnsurePentestToolsMCP` 首次创建时给 `worker/mainagent/pentest/auto` 授全量可见；
  阶段 agent 走一次性播种（`phase_agents_mcp_tools_v1`），按下面矩阵授工具级可见：

| phase | MCP 工具 |
|---|---|
| recon | `pentest_http_headers`, `pentest_web_fingerprint`, `pentest_dir_enum`, `pentest_jsfinder`, `pentest_subdomain_enum`, `pentest_port_scan`, `pentest_packer_fuzzer` |
| vuln_test | `pentest_http_headers`, `pentest_web_fingerprint`, `pentest_dir_enum`, `pentest_sqlmap`, `pentest_ssti_jinja2`, 其他 `pentest_ssti_*`, `pentest_packer_fuzzer`, `pentest_service_conn`, `pentest_get_job`, `pentest_cancel_job`, `pentest_read_artifact` |
| exploit | `pentest_jndi`, `pentest_frp`, `pentest_service_conn`, `pentest_get_job`, `pentest_cancel_job`, `pentest_read_artifact` |
| privesc | `pentest_service_conn`, `pentest_get_job`, `pentest_read_artifact` |
| lateral | `pentest_frp`, `pentest_port_scan`, `pentest_service_conn`, `pentest_get_job`, `pentest_cancel_job`, `pentest_read_artifact` |
| cleanup | `pentest_frp`（仅 `stop_frps` 模式由提示词约束）, `pentest_get_job`, `pentest_read_artifact` |

注意：`pentest_get_job`/`pentest_cancel_job`/`pentest_read_artifact` 是任务轮询/
产物读取的通用工具，需要跟随各自阶段的长任务工具一起授予。

Agent 管理 UI 的 MCP 区需要从“server 级开关”扩展为可展开的工具清单；后端 API
新增工具级可见性读写。若 UI 一期来不及，至少保证 API 可用、默认播种正确。

### 4.7 阶段提示词

每个阶段的默认提示词写入 `agent/promptcatalog.go` 的 `BuiltinPromptSeeds()`，由
`seedPrompts` 在启动时仅在空时播种。共同结构：

1. 角色与唯一职责（只做本阶段）。
2. 输入：从探索图/资产库/网络图读取什么。
3. 允许的动作与工具边界。
4. 写回协议：`record_fact` / `insert_assets` / `report_finding`（按阶段）。
5. 退出条件与交接：什么算完成、给 planner 留什么线索。
6. 红线：授权范围、操作约束、不得越阶段。

关键提示词要点：

- **recon**：不利用、不上报未触发漏洞；发现可疑点写 observed/inferred fact 交
  `vuln_test`；必须使用 `pentest_*` 侦察工具而非 Bash/curl 重复扫描。
- **vuln_test**：只验证；`report_finding` 必须有本次真实触发的请求/响应或命令输出；
  不建立持久化、不横向；确认后给 `exploit` 留下 finding id 与利用前置条件。
- **exploit**：只处理锚定 confirmed finding/observed fact 的意图；拿到访问后必须
  `upsert_host_access`，建立隧道/反代后必须 `register_pivot`；不做计划外横向。
- **privesc**：只在 active access 上工作；提权成功立即更新 `host_access.privilege`；
  新凭据走 `record_intelligence`。
- **lateral**：先从 `list_network_map` 读现有 pivot/段/访问；经 pivot 访问新目标；
  新段/新 pivot/新路径登记；不破坏目标、不清理日志。
- **cleanup**：仅在人工批准后；关闭本任务 pivot（`close_pivot`）、删除本平台上传的
  文件/创建的临时账号、恢复被改配置；把 access 标 closed/lost；不碰目标日志、
  审计、取证数据；输出清理清单与残留风险。

### 4.8 兼容性

- 旧 intent 无 `phase` → 通用 `worker`，行为不变。
- 通用 `worker` 的提示词、工具、技能不被修改；阶段 agent 是增量。
- 阶段 agent 缺省启用，但 planner 只有在新指南（代码注入）存在时才会打标；老库
  升级后立即生效。
- 若用户关闭某个阶段 agent，按 §4.4 fallback/strict 规则处理。
- `phase_agents_enabled` 总开关默认 true；设为 false 时 planner 指南不注入、
  `add_intent` 拒绝非空 phase，完全回到旧行为。

---

## 5. 内网资产模型

### 5.1 数据模型

新增 4 张表（`db/schema.sql`，全部 `IF NOT EXISTS`）：

#### `network_segments` — 网络分段/安全域

| 列 | 类型 | 说明 |
|---|---|---|
| `id` | INTEGER PK | |
| `company_id` | INTEGER NULL → companies | 归属企业；可空表示全局/未知 |
| `cidr` | TEXT NOT NULL | 如 `10.10.20.0/24`、`192.168.1.0/24` |
| `label` | TEXT NOT NULL DEFAULT '' | 如 `DMZ`、`办公网`、`生产区`、`域控区` |
| `layer` | TEXT NOT NULL DEFAULT 'internal' CHECK IN ('internet','boundary','internal') | 三层固定 |
| `parent_id` | INTEGER NULL → network_segments | 支持嵌套安全域 |
| `source_task_id` | INTEGER NULL → tasks | 来源任务（溯源，不级联删除） |
| `source` | TEXT NOT NULL DEFAULT '' | `recon`/`pivot`/`manual`/`import` |
| `confidence` | TEXT NOT NULL DEFAULT 'inferred' CHECK IN ('observed','inferred') | |
| `evidence` | TEXT NOT NULL DEFAULT '' | |
| `created_at` / `updated_at` | TIMESTAMP | |

唯一索引：`(COALESCE(company_id,0), cidr)`。

#### `pivots` — 隧道/跳板/反向代理

| 列 | 类型 | 说明 |
|---|---|---|
| `id` | INTEGER PK | |
| `task_id` | INTEGER NOT NULL → tasks ON DELETE CASCADE | 运行期资源按任务隔离 |
| `entry_asset_id` | INTEGER NULL → assets ON DELETE SET NULL | 被攻陷的入口主机 |
| `kind` | TEXT NOT NULL CHECK IN ('socks5','http','port_forward','reverse_http','tunnel') | |
| `listen_host` | TEXT NOT NULL DEFAULT '' | 操作侧监听地址 |
| `listen_port` | INTEGER NULL CHECK 1..65535 | |
| `proxy_url` | TEXT NOT NULL DEFAULT '' | `socks5://127.0.0.1:1080` 或反代 base URL |
| `remote_host` / `remote_port` | TEXT/INTEGER | 目标侧转发目标 |
| `target_cidr` | TEXT NOT NULL DEFAULT '' | 该 pivot 可达的网段 |
| `target_segment_id` | INTEGER NULL → network_segments ON DELETE SET NULL | |
| `status` | TEXT NOT NULL DEFAULT 'active' CHECK IN ('active','closed','failed') | |
| `owner_intent_id` | INTEGER NULL | 建立它的 intent |
| `owner_phase` | TEXT NOT NULL DEFAULT '' | |
| `evidence` | TEXT NOT NULL DEFAULT '' | FRP job id/命令输出/连接测试 |
| `created_at` / `last_check_at` | TIMESTAMP | |

索引：`(task_id, status)`、`(entry_asset_id)`、`(target_segment_id)`。

#### `host_access` — 主机访问状态

| 列 | 类型 | 说明 |
|---|---|---|
| `id` | INTEGER PK | |
| `task_id` | INTEGER NOT NULL → tasks ON DELETE CASCADE | |
| `asset_id` | INTEGER NOT NULL → assets ON DELETE CASCADE | |
| `kind` | TEXT NOT NULL CHECK IN ('shell','ssh','rdp','smb','token','web','other') | |
| `privilege` | TEXT NOT NULL DEFAULT '' CHECK IN ('','user','admin','system','domain_admin') | |
| `username` | TEXT NOT NULL DEFAULT '' | |
| `credential_ref` | TEXT NOT NULL DEFAULT '' | 凭据引用（不存明文密码；明文走现有 auth/credentials） |
| `pivot_id` | INTEGER NULL → pivots ON DELETE SET NULL | 经哪个跳板获得 |
| `status` | TEXT NOT NULL DEFAULT 'active' CHECK IN ('active','lost','closed') | |
| `evidence` | TEXT NOT NULL DEFAULT '' | |
| `owner_intent_id` | INTEGER NULL | |
| `created_at` / `updated_at` | TIMESTAMP | |

唯一索引：`(task_id, asset_id, kind, COALESCE(credential_ref,''))`。

#### `network_paths` — 非包含关系边

| 列 | 类型 | 说明 |
|---|---|---|
| `id` | INTEGER PK | |
| `task_id` | INTEGER NOT NULL → tasks ON DELETE CASCADE | |
| `src_kind` / `src_id` | TEXT/INTEGER CHECK IN ('asset','segment','pivot') | |
| `dst_kind` / `dst_id` | TEXT/INTEGER CHECK IN ('asset','segment','pivot') | |
| `rel` | TEXT NOT NULL CHECK IN ('reaches','via','trusts') | |
| `pivot_id` | INTEGER NULL → pivots ON DELETE SET NULL | 经哪个跳板 |
| `confidence` | TEXT NOT NULL DEFAULT 'inferred' CHECK IN ('observed','inferred') | |
| `evidence` | TEXT NOT NULL DEFAULT '' | |
| `created_by_phase` | TEXT NOT NULL DEFAULT '' | |
| `created_at` | TIMESTAMP | |

唯一索引：`(task_id, src_kind, src_id, dst_kind, dst_id, rel, COALESCE(pivot_id,0))`。

#### `assets` 扩展列

- `segment_id INTEGER NULL → network_segments ON DELETE SET NULL`
- `via_pivot_id INTEGER NULL → pivots ON DELETE SET NULL`

通过 `ensureAssetNetworkColumns`（仿现有 `ensureAssetImportColumns`）在启动时
`ALTER TABLE ADD COLUMN`，老库自动补齐；`schema.sql` 的新库建表语句也包含这两列。
不新增 `assets.type` 枚举值。

### 5.2 分区/安全域推导

`coverageZone` 改为三级优先：

1. `asset.segment_id` 有值 → 用 segment.layer（segment 的 label 作为 zone_reason
   的一部分）。
2. `asset.via_pivot_id` 有值 → `internal`（经跳板发现的内网资产）。
3. 现有 IP 私有性/kind 回退逻辑。

`zone_reason` 明确写出证据，例如“所属网段 10.10.20.0/24（生产区）”“经 pivot #3
可达”“私有、回环或链路本地地址”。

### 5.3 存储 API

新增 `db/network.go`：

```go
type NetworkStore struct { db *DB }

// AssetStore.Network() 返回与当前 asset store 共享连接的 NetworkStore。
func (s *AssetStore) Network() *NetworkStore

// segments
func (n *NetworkStore) UpsertSegment(taskID int64, req SegmentReq) (int64, error)
func (n *NetworkStore) ListSegments(companyID *int64, taskID int64) ([]NetworkSegment, error)
func (n *NetworkStore) GetSegment(id int64) (*NetworkSegment, error)

// pivots
func (n *NetworkStore) CreatePivot(taskID int64, req PivotReq) (int64, error)
func (n *NetworkStore) ListPivots(taskID int64, status string) ([]Pivot, error)
func (n *NetworkStore) ClosePivot(taskID, id int64, reason string) error

// host access
func (n *NetworkStore) UpsertHostAccess(taskID int64, req HostAccessReq) (int64, error)
func (n *NetworkStore) ListHostAccess(taskID int64, assetID int64, status string) ([]HostAccess, error)
func (n *NetworkStore) SetHostAccessStatus(taskID, id int64, status string) error

// paths
func (n *NetworkStore) AddPath(taskID int64, req PathReq) (int64, error)
func (n *NetworkStore) ListPaths(taskID int64) ([]NetworkPath, error)

// asset link
func (n *NetworkStore) SetAssetNetwork(assetID int64, segmentID, pivotID *int64) error
```

所有写入校验 `task_id` 归属、CIDR 合法性、外键存在性；`UpsertSegment` 按
`(company_id, cidr)` 幂等。

### 5.4 工具

新增 `agent/tools_network.go`（挂在 `ToolSet`，通过 `t.as.Network()` 访问存储）：

| 工具 | 说明 |
|---|---|
| `register_network_segment` | 登记/更新网段：cidr、label、layer、parent_cidr/parent_id、confidence、evidence。返回 id。 |
| `register_pivot` | 登记跳板：entry_asset_id、kind、listen_host/port、proxy_url、remote_host/port、target_cidr、target_segment_id、owner_intent_id、evidence。自动创建 `network_paths`（entry→pivot、pivot→target_segment）。返回 id。 |
| `close_pivot` | 关闭跳板：pivot_id、reason、status=closed；可选同时把经它的 access 标 lost。 |
| `upsert_host_access` | 登记/更新主机访问：asset_id、kind、privilege、username、credential_ref、pivot_id、status、evidence。 |
| `list_network_map` | 读当前任务的 segments/pivots/access/paths；支持 `include_closed`、`segment_id` 过滤。 |
| `link_network_path` | 显式登记非包含关系（reaches/via/trusts），横向阶段用。 |

`insert_assets` 扩展：每个 asset item 增加可选 `segment_id`、`via_pivot_id`。由于现有
5 类 upsert 的 SQL 很长，**不在 upsert SQL 里加列**；在每次 upsert 返回 id 后调用
`Network().SetAssetNetwork(assetID, segmentID, pivotID)`。这样改动集中、对导入管线
无影响。

`register_pivot` 与现有 `pentest_frp` 的关系：

- `pentest_frp` 负责实际部署 frps/frpc、生成配置、停止远端服务；
- `register_pivot` 负责把“已经建立的隧道/反代”登记为平台资产，供 planner 和后续
  阶段发现；
- exploit/lateral 阶段的提示词要求：调用 `pentest_frp` 成功后，必须用返回的
  `proxy_type`/`server_addr`/`remote_port` 或反代 URL 调用 `register_pivot`；
- cleanup 阶段调用 `pentest_frp` 的 `stop_frps` 模式后调用 `close_pivot`。

### 5.5 阶段职责

| phase | 网络模型写入 |
|---|---|
| recon | 可选：按公网 IP/域名的 /24 推断 `internet` 段；不写 pivot/access |
| vuln_test | 不写网络模型，只写 finding |
| exploit | 拿到 shell → `upsert_host_access`；建立隧道/反代 → `register_pivot`；目标资产 `via_pivot_id`/`segment_id` |
| privesc | 更新 `host_access.privilege`；新凭据 `record_intelligence` |
| lateral | `list_network_map` 读现有资源；`insert_assets` 带 segment/via_pivot；`register_network_segment`、`register_pivot`、`link_network_path`、`upsert_host_access` |
| cleanup | `close_pivot`、`upsert_host_access(status=closed/lost)`；不新增探测 |

### 5.6 拓扑图

`db/task_scope.go` 的 `CoverageGraphNode.Kind` 增加 `segment`、`pivot`：

- `BuildCoverageGraph` 额外查询：
  - 任务范围内资产引用的 segments；
  - 任务的全部 pivots；
  - 任务的全部 paths；
  - 资产到 segment 的成员边；
  - pivot→entry asset、pivot→target segment；
  - paths 的可达边。
- 节点：
  - `segment`：key `s:<id>`，label 为 label 或 cidr，zone = layer；
  - `pivot`：key `p:<id>`，label 为 `<kind> <entry>`，zone 取 entry asset 的 zone，
    没有 entry 时 internal；
- 边：
  - `asset → segment`：成员关系；
  - `pivot → entry asset`、`pivot → target segment`；
  - `network_paths` 的 `reaches/via/trusts`，前端用不同线型；
- 只读/已关闭 pivot 仍展示但标记 status。

前端：

- `frontend/src/lib/coverageLayout.ts`：扩展 `CoverageGraphNode.kind` 联合类型；
  `computeZone` 对 segment 直接用 zone，对 pivot 回退 entry 的 zone；布局仍按三列。
- `frontend/src/components/task/coverage/CoverageGraph.tsx`：为 segment/pivot 增加
  形状/颜色/图例；path 边用虚线。
- `frontend/src/components/task/coverage/NodeDrawer.tsx`：展示 cidr/label/layer、
  pivot kind/proxy_url/status、host_access kind/privilege/status、path 证据。
- `frontend/src/lib/types.ts` + API DTO 增加新字段。
- Agent 管理页：MCP 工具级可见性（可折叠清单）；阶段 agent 卡片自动出现。
- 资产页：一期在抽屉展示 segment/pivot/access；筛选器可二期。

### 5.7 流量录制

本期（一期）：

- 不做自动路由。agent 通过 `list_network_map` 拿到 `proxy_url`，在 Bash 中显式使用
  （`curl --socks5-hostname`、`proxychains4`、`ALL_PROXY`）。
- `reverse_http` 型 pivot 的 base URL 是公网/边界可达的，HTTP 流量仍经现有录制代理，
  正常留痕。
- `socks5`/`port_forward` 的内网明文流量不经录制代理；提示词要求 agent 把关键命令
  输出写进 evidence/fact，并在报告里说明未绑定流量证据。
- `register_pivot` 的 evidence 记录 FRP job id、连接测试结果，作为可追溯证据。

二期（另行设计）：

- `traffic.SetUpstreamResolver(func(*http.Request) *url.URL)`，按目标 CIDR → pivot
  proxy 路由；需要解决 task 归属和 CIDR 冲突；本期不实现。

---

## 6. 代码改动地图

| 文件 | 改动 |
|---|---|
| `db/schema.sql` | 新增 4 张表；`assets` 新库建表加两列 |
| `db/db.go` | `builtinAgents` 增加 6 个阶段 agent；调用新迁移/播种函数 |
| `db/assets.go` | `Asset` 增加 `SegmentID`/`ViaPivotID`；`ensureAssetNetworkColumns`；`SetAssetNetwork` |
| `db/network.go`（新） | `NetworkStore` 与全部 CRUD |
| `db/task_scope.go` | `coverageZone` 三级优先；`BuildCoverageGraph` 加 segment/pivot/path 节点与边 |
| `db/config.go` | 可选：MCP 工具级可见性 API |
| `agent/promptcatalog.go` | 6 个阶段提示词 + `BuiltinPromptSeeds` |
| `agent/toolcatalog.go` | 阶段工具绑定矩阵、`order` 扩展、`BuiltinToolSeeds` |
| `agent/worker.go` | `agentKey` 参数化；`workerSystem`；`AugmentTools`；settlement |
| `agent/tools.go` | `add_intent` 增加 phase；planner 禁用 cleanup |
| `agent/tools_insert.go` | `insert_assets` 增加 segment_id/via_pivot_id 并回写 |
| `agent/tools_network.go`（新） | 6 个网络工具 |
| `agent/tools.go`/`tools_insert.go` | `AllDomainTools`/`WorkerTools` 纳入网络工具 |
| `server/task_llm.go` | `taskAgentBundle.phaseWorkers`；按 phase 构建 worker；pinned phase worker |
| `server/engine.go` | 先 claim 再选 worker；`workerResolveIntent`；前置条件；fallback/strict |
| `server/server.go` | 接线 `workerResolveIntent`；阶段播种调用 |
| `server/assembly.go` | MCP 工具级过滤；阶段 MCP 可见性播种 |
| `server/orchestration.go` | 阶段工具绑定迁移；cleanup 审批工具（如需要） |
| `server/ctf_skills_seed.go` | 不改；阶段技能走新播种 |
| `desktop/skills/pentest-cleanup/SKILL.md`（新） | 清理流程技能 |
| `desktop/skills_extract.go` | 不 bump 版本；清理技能由 server 播种补写到已有安装 |
| `frontend/src/lib/coverageLayout.ts` | 新 kind/zone 逻辑 |
| `frontend/src/components/task/coverage/CoverageGraph.tsx` | 新节点/边样式 |
| `frontend/src/components/task/coverage/NodeDrawer.tsx` | 新详情字段 |
| `frontend/src/lib/types.ts` / API stores | 新 DTO |
| `frontend/src/components/agents/*` | MCP 工具级可见性（若一期做 UI） |

---

## 7. 迁移与播种

全部幂等，启动时执行：

1. `schema.sql`：`CREATE TABLE IF NOT EXISTS` 4 张新表；新库 `assets` 建表带两列。
2. `ensureAssetNetworkColumns`：老库 `ALTER TABLE assets ADD COLUMN`（列不存在时）。
3. `seedBuiltins`：插入 6 个阶段 agent（`ON CONFLICT (key) DO UPDATE` 只更新
   name/description，不覆盖用户配置）。
4. `seedPrompts`：为 6 个阶段 agent 播种默认提示词（仅空时）。
5. 工具绑定迁移 `seedPhaseAgentToolBindings`（flag `phase_agents_tool_bindings_v1`）：
   - 用 `AddAgentToToolBinding(phase, keys)` 把共享工具加入每个阶段；
   - 新库由 `BuiltinToolSeeds` 直接生成，迁移只对老库补齐。
6. 技能播种 `seedPhaseAgentSkills`（flag `phase_agents_skills_v1`）：
   - `agent_skill_visibility` 逐条 `INSERT ... ON CONFLICT DO NOTHING`；
   - 不覆盖用户后来的关闭。
7. MCP 工具级播种 `seedPhaseAgentMCPTools`（flag `phase_agents_mcp_tools_v1`）：
   - 找到 `Pentest Tools` server id；
   - 为阶段 agent 写入 `agent_visibility(agent_id,'mcp',server_id,mcp_tool_name)`；
   - 若 sidecar 尚未注册，等 `EnsurePentestToolsMCP` 之后重试/在下次启动补齐。
8. 清理技能 `seedCleanupSkill`（flag `phase_agents_cleanup_skill_v1`）：
   - 若 `skillDir/pentest-cleanup/SKILL.md` 不存在，写入内置内容；
   - 不覆盖已有目录/用户修改。
9. CTF 技能播种保持原样；阶段 agent 不默认获得 CTF 技能（除非用户手动开启）。

回滚：本期只新增表和列，不删除/重命名；删除阶段 agent 或关闭总开关即可回到旧
行为。备份见文件头。

---

## 8. 清理技能内容边界

`desktop/skills/pentest-cleanup/SKILL.md` 只包含：

- 盘点本任务/本平台产生的产物：上传文件、webshell、临时账号、计划任务、服务、
  隧道进程、frpc/frps 部署目录、测试数据。
- 逐项删除/恢复，并记录命令与结果。
- 关闭 pivot、标记 host_access closed/lost。
- 输出残留清单与未清理原因。
- 明确禁止：删除/篡改目标日志、审计记录、取证数据；伪造时间戳；清除与本次测试
  无关的内容。

---

## 9. 测试策略

### 9.1 后端单元/集成

- `db/network_test.go`：segment/pivot/access/path CRUD、幂等 upsert、CIDR 校验、
  任务隔离、关闭 pivot 后的状态。
- `db/task_scope_test.go`：zone 三级优先；coverage graph 包含 segment/pivot/path
  节点与边；无 segment 的旧数据回退不变。
- `db/migrate_test.go`：老库启动后新表/新列存在；重复启动幂等。
- `agent/tools_network_test.go`：工具 schema/参数校验/写回；`insert_assets` 带
  segment/via_pivot。
- `agent/worker_prompt_test.go`：阶段 key 渲染对应提示词；fallback 到 worker。
- `agent/toolcatalog_test.go`：阶段工具绑定矩阵；共享工具并集。
- `server/engine_phase_test.go`：伪造 intent phase；路由到对应 worker；阶段 agent
  禁用时 fallback/strict；前置条件 blocked；cleanup 由 planner 创建被拒。
- `server/assembly_test.go`：MCP 工具级可见性过滤（有 tool rows 只显示这些；无则
  全部）。
- `server/phase_seed_test.go`：播种 flag 幂等；用户关闭不被覆盖。

### 9.2 前端

- `coverageLayout` 单测：segment/pivot 节点分区、path 边、旧数据回退。
- `CoverageGraph`/`NodeDrawer` 组件测试：新节点渲染、详情字段。
- Agent 管理 MCP 工具清单测试（若一期做 UI）。

### 9.3 手工冒烟

1. 启动应用，确认 Agents 页出现 6 个阶段 agent，提示词/技能/工具正确。
2. 新建任务，planner 生成带 phase 的 intent；观察活动里 worker 名称/阶段正确。
3. 构造 exploit intent 无 finding 前置 → 应 blocked 并给出原因；补 finding 后可执行。
4. 用假数据/手工调用网络工具：注册 segment/pivot/access/path，刷新拓扑图可见。
5. cleanup：planner 创建被拒；主 agent/人创建且 `cleanup_approved=true` 后可执行，
   关闭 pivot 后拓扑状态更新。
6. 回归：旧任务（无 phase）仍由通用 worker 执行；现有测试全绿。

---

## 10. 实施顺序

1. **DB 层**：schema 新表/列、`ensureAssetNetworkColumns`、`NetworkStore`、coverage
   graph zone/节点/边；先写测试。
2. **阶段 agent 播种**：`builtinAgents`、提示词、工具绑定、技能映射、MCP 工具级
   可见性；先写播种幂等测试。
3. **Worker 参数化**：`agentKey`、提示词渲染、`AugmentTools`、settlement；保持通用
   worker 行为不变。
4. **Intent 阶段与路由**：`add_intent` phase、planner 指南、engine 先 claim 再选
   worker、fallback/strict。
5. **前置条件**：exploit/privesc/lateral/cleanup；blocked 活动；开关。
6. **网络工具**：6 个工具 + `insert_assets` 扩展 + FRP 协作提示。
7. **前端**：coverage 新节点/边/详情；Agent MCP 工具清单（可后置）。
8. **回归/文档**：全量测试、手工冒烟、`docs/pentest-tools.md`/README 更新、
   CHANGELOG。

每步独立可编译、测试通过后再进入下一步；不一次性大提交。

---

## 11. 风险与缓解

| 风险 | 缓解 |
|---|---|
| SQLite 老库 ALTER TABLE 失败/锁 | 仿现有 `ensure...Columns`，幂等、启动时执行；备份已就绪 |
| 阶段 agent 播种覆盖用户配置 | 只 `INSERT ... ON CONFLICT DO NOTHING` / 只更新 name/description；提示词仅空时播种 |
| planner 老提示词没有阶段指南 | 指南代码注入，不依赖 DB 提示词 |
| worker pool 固定 profile 与阶段冲突 | 按 `(profileID, phase)` 缓存 pinned worker；失败回退通用 pinned worker |
| MCP 工具级过滤改变旧行为 | 无 tool rows 时维持 server 级全量；只有显式 tool rows 才过滤 |
| 阶段隔离被 Bash 绕过 | 明确文档化：这是软隔离；配合前置条件、intercept 规则、审计。真正沙箱二期 |
| 内网流量无录制证据 | 一期要求命令输出写 evidence；反代走录制代理；二期做上游路由 |
| 清理误删目标数据 | 只允许清理本平台产物；`cleanup_approved` 人工闸门；技能明确禁止日志/取证操作 |
| 大表加列/建索引耗时 | 只加 NULL 列，不重建表；新表索引在创建时建 |

---

## 12. 开放问题

无阻塞项。以下为默认决策，实施中可调整：

- 阶段 agent 的默认 `run_seconds`/`max_turns` 是否按上表固定，还是全部继承通用
  worker（当前选上表）。
- Agent 管理页 MCP 工具级 UI 是否一期完成（后端 API 必须一期完成；UI 可紧随）。
- 清理审批用任务设置 `cleanup_approved` 还是复用 intercept 审批（当前选任务设置，
  简单可控）。
