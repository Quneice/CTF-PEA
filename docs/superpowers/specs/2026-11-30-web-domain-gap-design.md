# Web 领域缺口占位补齐设计（2026-11-30）

## 背景

2026-11-28 的 CTF-NET 差集补齐后，Web 测试分类覆盖了 SQL/XSS/SSRF/LFI/上传/PHP
弱类型/RCE/Web 求解。以「渗透工程师 + CTF 选手」双视角复审目录，仍有大量高频
Web 漏洞类别完全没有对应条目（既无真实工具也无规划卡）。本轮只新增规划中占位，
不接入任何真实执行逻辑。

## 缺口分析（补齐前完全缺失的类别）

- **XXE**：无任何条目。文件型 XXE（SVG/DOCX/XLSX）与无回显 OOB 利用都是
  CTF + 实战的常客。
- **OOB/DNSLog 平台**：盲 SQLi、盲 SSRF、XXE、命令注入的带外验证都依赖它，
  现有条目均假设有回显或未覆盖带外。
- **HTTP 协议类**：请求走私（含 HTTP/2 降级）、Web 缓存投毒/欺骗、Host 头攻击、
  CRLF 注入、开放重定向、CORS/JSONP、CSRF PoC 生成、WebSocket（CSWSH）、
  竞态条件（单包并发）全部缺失。
- **客户端/安全头**：原型链污染（含 DOM Clobbering）、CSP 分析绕过、安全响应头
  基线检查缺失。`http_headers` 只取头，不做基线评估。
- **NoSQL 注入**：漏洞利用分类的 MongoDB 工具是服务端利用，不是 Web 层
  `$ne/$regex` 操作符注入。
- **PHP 深入**：`disable_functions`/`open_basedir` 绕过、php://filter chain RCE
  是 PHP 类 CTF 的固定题型。
- **反序列化**：只有 PHP serialize PoC 生成；Python Pickle/PyYAML 缺失。
- **前端逆向**：加密签名参数还原 / AST 反混淆是 CTF Web 与企业 SRC 的必备能力，
  `jsfinder` 只提取接口不做还原。
- **后渗透 Web**：Webshell 生成/免杀/连接管理（蚁剑/冰蝎/哥斯拉兼容）、Java 内存马
  注入管理、反弹 Shell 生成与多协议监听均缺失。
- **工作台**：Intruder 式批量模糊测试（payload 位 + 攻击模式）只有重放单请求，
  没有并发模糊；越权/IDOR 批量对照、CMS 专项扫描（WP/Joomla/Drupal）、
  子域名接管检测（subdomain-enum 只枚举不验证接管）也缺失。

## 决策

- **粒度**：沿用既有目录粒度（如 SSRF 拆 3 张卡），XXE 拆「有回显探测」与
  「带外利用」两张；协议与逻辑各一张卡不细分。
- **分类**：按现有分类语义放置，不新增分类——子域名接管入 `pentest.scan`
  （枚举后的验证步骤）；越权/CMS 专项入 `pentest.vuln`；Webshell 与内存马入
  `pentest.exploit`（后渗透辅助）；反弹 Shell 入 `pentest.tunnel`（监听回收会话）；
  Intruder 入 `pentest.proxy`（流量/重放工作台延伸）；其余 21 项入 `pentest.web`。
  `pentest.tunnel` / `pentest.proxy` 此前无占位卡，本轮首次出现。
- **不新增**（已有覆盖或超出 Web 范围）：OAuth/OIDC/SAML 测试、LDAP/XPath/XSLT
  注入、点击劫持独立卡（并入安全头基线描述）、DOM Clobbering 独立卡（并入原型链
  污染）、验证码识别、CMS 解析漏洞独立卡（IIS 解析卡已有）、`http_headers` 安全
  分析改造（本轮不动已实现工具）。

## 新增 28 项

`pentest.web`（21）：`xxe-basic`、`xxe-oob`、`oob-platform`、`nosql-inject`、
`prototype-pollution`、`csp-bypass`、`security-headers`、`crlf-inject`、
`open-redirect`、`host-header`、`request-smuggling`、`cache-poison`、`cors-test`、
`csrf-poc`、`websocket-test`、`graphql-test`、`race-condition`、
`php-disable-funcs`、`php-filter-chain`、`python-deser`、`js-reverse`。

`pentest.scan`（1）：`subdomain-takeover`。`pentest.vuln`（2）：`idor-authz`、
`cms-scan`。`pentest.exploit`（2）：`webshell-mgr`、`memshell`。
`pentest.tunnel`（1）：`reverse-shell`。`pentest.proxy`（1）：`intruder`。

## 验证

- `pentestCatalog.ts` 新增 28 个唯一 ID；全部为 `planned` 卡、不可点击
  （`pentestToolsPage` 新增用例逐卡断言 `aria-disabled` 且无链接）。
- `npx vitest run`（110 文件 / 966 用例）与 `npx tsc --noEmit` 全部通过。
- 后端与 sidecar 不改动。
