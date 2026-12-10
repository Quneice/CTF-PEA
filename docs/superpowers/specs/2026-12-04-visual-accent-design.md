# 视觉增强:彩色图标与渐变点缀 设计(小改动)

日期:2026-12-04
状态:已批准(用户选定方案 A + Dashboard 渐变顶边)

## 意图

现状:全站零渐变、侧栏 14 个导航图标全部 slate 单色、唯一强调色是 emerald(仅 active 态),视觉单调。

## 决策(与用户对齐)

- 选定方案:**侧栏彩色图标瓦片 + 克制点缀**,外加 Dashboard 统计卡渐变顶边(方案 B 中收益最高的一块)
- 否决:全站按钮/标题渐变(花哨风险)、主题化 accent CSS 变量系统(工程量大短期收益低)

## 设计

1. **侧栏图标瓦片**(AppLayout.tsx):14 个导航项各配专属色对,图标置于 `h-6 w-6 rounded-md bg-gradient-to-br from-X-500 to-X-600 text-white` 渐变小方块中;hover `scale-105` + 阴影过渡;active 态瓦片加强阴影 + 文字/背景用该项专属色(替代现有全局 emerald active)。折叠组头(渗透工具=purple、平台管理=slate)同规则;logo ShieldAlert 加 emerald→teal 渐变底。
2. **颜色分配**(完整类名字面量写入映射表,Tailwind JIT 不支持插值):仪表盘 sky / 对话 violet / 任务 amber / 资产 cyan / 侦察 emerald / 流量 indigo / HTTP 拦截 orange / 重放器 fuchsia / 爆破 rose / 漏洞发现 red / Nday teal / 工作空间 blue / 渗透工具 purple / 平台管理 slate。
3. **Dashboard 六卡渐变顶边**:SystemHealth emerald→teal、AssetCounts cyan→blue、FindingOverview red→rose、TrafficRecent indigo→sky、ActivityFeed violet→purple、PendingApprovals orange→amber;以 `-mx-4 -mt-4` 负边距条贴卡片顶边(不重构卡片容器)。
4. **暗色模式**:全部效果带 `dark:` 对应(文字色 dark:text-X-400、阴影用色彩透明度在两种模式下都成立)。

## 非目标

- 不动按钮体系、页面标题、AppTabs(保持现有 emerald 体系)
- 不引入新依赖、不改 tailwind 主题配置

## 测试

- 扩展 `src/layouts/__tests__/appLayout.test.tsx`:断言各导航项携带专属渐变类、14 项颜色两两不同、active 项使用专属色而非 emerald
- Dashboard 卡:断言渐变顶边类存在
