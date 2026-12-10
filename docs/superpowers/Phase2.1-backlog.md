# Phase 2.1 待办单(Phase 2 终审 B 档携带项 + 裁定事项)

来源:Phase 2 全分支终审(fable,6 遍)携带项分诊 B 档 16 条 + 终审裁定遗留。
优先序为终审建议序;前三条为可见功能缺口,其后为数据丢失面,其余按序跟进。

## 可见功能缺口(优先)

1. **FindingCaseReviewPanel(整理建议面板)未迁移**——上游 case 页在非只读时于 tabs 上方渲染(整理建议 + review runs);桌面 case 页缺此区。
2. **dashboard 无「最近发现」列表**——上游仪表盘展示最近 8 条发现列表(5s 拉 findings 列表);桌面用 stats 聚合概览(15s)收窄了该区,补一张卡。
3. **sendMessage 旧分段语义对照**(Ruling-15)——查看旧 main 分段时输入框仍按 currentSeg 发送,与上游 sessions-tab InputGroup 的 seg 语义逐行对照后修正。

## 数据丢失面

4. **ScopeCard 全失败仍清空 textarea**(T6)——粘贴长文本全失败后无法重试;仅 `added>0 && failed.length===0` 时清空。
5. **Repeater 覆盖式播种无确认**(T15)——草稿非空且异于 seed 时先 ConfirmDialog。
6. **skills saveFile post-await 无条件 dirty:false**(T20)——保存 A 期间切到 B 编辑,B 的 dirty 被静默清除;比对 save 时捕获的 skill/path 再落。
7. **newMainSession catch 缺 taskId 守卫**(Ruling-21)——切任务后旧任务错误串瞬时落入新任务 error;一行守卫。

## 行为/一致性

8. **sessions store 写守卫补 catch 路径全面对齐** + **守卫形态收敛**:把 `stores/agents/agentsGuard.ts` 的 `createDetailGuard()` 提为全库唯一守卫形态;B/C 档"窄窗口竞态簇"迁移时顺手补齐。
9. **LinkTrafficDialog 客户端过滤补 evidence 字段**(T8)——仅 evidence 命中的发现被假阴性隐藏。
10. **ModelPoolCard void saveSettings 补 catch**(T24)——池开关失败无提示(unhandled rejection)。
11. **files 根目录失败被吞成空态**(T9)——失败态与空态分开渲染。
12. **审批详情轮询失败停摆**(T12)——非 pending 行详情拉取失败后轮询链停;失败时重挂或加手动刷新。
13. **apiDownload 401 不广播登出**(T1)——与 api() 行为对齐(复用 notifyUnauthorized,导出之)。
14. **createSkill 可见性 fire-and-forget 补 catch+toast**(T20)。
15. **activities 无上限 + 每帧全量 merge O(n²)**(T5)——长任务性能;封顶 + 增量 merge;顺手删 useSessionsStore.ts:205 死分支。
16. **chat send 成功早退输入框残留 / catch error 静默**(T25)——残留清理 + per-会话 error 或 toast;chatSendMode memoryMode 遮蔽一并看。
17. **杂项 UX**:流量工具行内 Switch 未接 pending 禁用(T20);notify 掩码密钥「清除」通道(T21);Repeater 任务域状态条文案(T15);agents stale 早退标志复位(T19);Esc 层栈理论错序(同 commit 嵌套渲染,escStack 注释)。

## 架构与流程

- **types.ts 冻结**:例外续期(1062 行纯声明)但停止增长——新域类型就近放域文件,types.ts 只收跨域共享类型。
- **死代码一次清理**:PlaceholderPage.tsx、ExplorationGraph emptyHint、agents lastCall、TreeRow live prop、useLogsStore:7 头注释、T5 ingest 短路死分支等(终审 C 档簇清单)。
- **SDD 流程改进**:改共享页面/路由语义时 grep 全部入链(终审 I-2/I-4 的教训,已建议进检查单)。

## 服务器对照遗留(Ruling-15/20 关联)

- 批量条对终态任务 pause/resume 的 400 呈现方式与上游对照(Ruling-20)。

## 启动体验(2026-11-23 真机发现)

18. **Boot 失败(端口被占)窗口显示 Not Found**——旧实例占 18787 时,新 exe Boot 失败 → BackendAddr() 空 → 前端相对请求打到 Wails assetserver → 404。修法:App.tsx 对 `BootState()==="failed"` 渲染显式错误页(含"端口被占用,请退出旧实例"指引),对 `BackendAddr()===""` 阻止任何 api 请求;顺带考虑 Boot 失败时尝试/提示检测占用进程。
