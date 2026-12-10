# 后渗透杀伤链占位补齐设计（2026-11-30）

## 背景

第一轮缺口分析聚焦 Web 漏洞类型，但渗透测试的完整流程还包括拿到初始权限之后的
阶段：权限获取 → 权限提升 → 权限维持 → 横向移动 → 痕迹清理。对照目录，这些
阶段除 `pentest.assist.privesc-help`（提权辅助，一张速查卡）外完全没有对应条目。
本轮按杀伤链补齐：新增 4 个后渗透分类、30 个规划中占位卡，不接入真实执行逻辑。

## 杀伤链对照

| 流程阶段 | 补齐前覆盖 | 本轮处理 |
| --- | --- | --- |
| 信息收集 | `pentest.recon` + `pentest.scan`（含真实工具） | 不动 |
| 漏洞测试 | `pentest.vuln` + `pentest.web`（含 sqlmap 真实接入） | 不动 |
| 漏洞利用 | `pentest.exploit`（57 工具族占位）+ Web RCE/JNDI/SSTI | 补 1 项「Shellcode 加载器 / 免杀」 |
| 权限获取 | 由漏洞利用与 Web RCE 覆盖（getshell 动作） | 不单设分类，见决策 |
| 权限提升 | 仅 assist 一张速查卡 | 新增 `pentest.privesc`（8 项） |
| 权限维持 | 无 | 新增 `pentest.persist`（7 项） |
| 横向移动 | 无 | 新增 `pentest.lateral`（9 项） |
| 痕迹清理 | 无 | 新增 `pentest.cleanup`（5 项） |

## 决策

- **权限获取不单设分类**：getshell 动作（RCE/SSTI/JNDI/反序列化/上传）已在漏洞利用
  与 Web 测试分类中，重复设类只会制造空壳分类。
- **分类顺序按杀伤链排列**：`PENTEST_CATEGORIES` 在 exploit 后插入 privesc →
  persist → lateral，cleanup 置于 assist 与 AI 渗透之间，工具页分组即渗透流程
  阅读顺序。
- **合并重复项**：`pentest.assist.privesc-help`（提权信息收集与利用面速查）与新
  privesc 分类的枚举/速查卡完全重叠，按 11-28 惯例合并删除。
- **凭据抓取放横向移动**：密码/哈希抓取通常在拿到第一台机器后为横向做准备；
  服务口令爆破已有 `pentest.vuln.password-crack`，不重复建卡。
- **对抗性条目收敛**：免杀/加载器、C2 对接等卡片只做目录占位与授权提醒描述，
  不产生任何执行入口；实现时再按 sidecar 的目标白名单/审批规则接入。

## 新增 30 项

- `pentest.privesc`（8）：`linux-recon`、`linux-kernel`、`linux-sudo`、
  `container-escape`、`windows-recon`、`windows-kernel`、`windows-uac`、`database`。
- `pentest.persist`（7）：`windows-startup`、`windows-advanced`、`linux-startup`、
  `linux-advanced`、`domain`、`c2`、`inventory`。
- `pentest.lateral`（9）：`cred-dump`、`pth-ptt`、`remote-exec`、`domain-recon`、
  `kerberos`、`adcs`、`ntlm-relay`、`share-hunt`、`session-hijack`。
- `pentest.cleanup`（5）：`windows-log`、`linux-log`、`timestomp`、`batch`、
  `self-audit`。
- `pentest.exploit`（+1）：`loader-av`。

删除 1 项：`pentest.assist.privesc-help`（并入 privesc 分类）。

## 验证

- `pentestToolsPage` 新增 2 个用例：4 个新分类标题出现；逐卡断言 20 张代表性
  占位为 `aria-disabled` 且无链接；`提权辅助` 不再单独展示。
- `npx vitest run` 全量（110 文件 / 968 用例）与 `npx tsc --noEmit` 通过；
  占位 ID 无重复（`pentest.*` 共 206 条 = 192 占位 + 14 分类）。
- 后端与 sidecar 不改动。
