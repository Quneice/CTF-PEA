import { lazy, type ComponentType, type LazyExoticComponent } from 'react';

/**
 * 任务详情 tab 注册表 —— 全计划唯一的 tab 接线点。
 * 顺序与上游一致(up:web/src/app/(main)/function/tasks/detail/page.tsx):
 * sessions, overview, graph, broadcast, findings, intelligence, retests,
 * traffic, files, assets, coverage, intercept, report
 *
 * 已实现:sessions(Task 5 会话树/SSE 活动流)/ overview(Task 6 目标/约束/范围/意图重跑/token)/
 * graph(Task 7 探索链路图 React Flow)/
 * findings(Phase 1 迁移)、broadcast / retests / report(Task 4)/
 * intelligence(Task 9 参数化 IntelligencePanel)/ files(Task 9 文件树/预览/打包下载)/
 * assets(Task 10 类型分览/DSL 搜索/scope 批量导入)/ coverage(Task 11 G6 覆盖图/折叠分区/拓扑映射)/
 * intercept(Task 12 任务域 ApprovalRecords:待审批/历史/详情/执行回放)、
 * traffic(Task 15 全局流量列表 TrafficHistory,taskId 传入即任务域)。
 * 至此 13 个 tab 全部落地(占位机制移除);后续新增 tab 直接注册 `lazy(() => import('./XxxTab'))`。
 * 复测 tab 与全局 findings 页共用 components/finding/RetestPanel(单漏洞面板)。
 *
 * 外壳约定:`?tab=<key>` 双向同步;未知 key 回退 sessions。
 */

/** 每个 tab 组件统一收 taskId(详情页路由参数),自取数据。terminal 仅终态任务为 true(报告 tab 用于启用「重新生成」)。 */
export interface TaskTabProps {
  taskId: string;
  terminal?: boolean;
}

export type TaskTabComponent = LazyExoticComponent<ComponentType<TaskTabProps>>;

export interface TaskTabEntry {
  key: string;
  label: string;
  component: TaskTabComponent;
}

export const TASK_TABS: TaskTabEntry[] = [
  { key: 'sessions', label: '会话', component: lazy(() => import('./sessions/SessionsTab')) },
  { key: 'overview', label: '总览', component: lazy(() => import('./overview/OverviewTab')) },
  { key: 'graph', label: '探索链路', component: lazy(() => import('./GraphTab')) },
  { key: 'attack-path', label: '攻击路径', component: lazy(() => import('./AttackPathTab')) },
  { key: 'broadcast', label: '播报板', component: lazy(() => import('./BroadcastTab')) },
  { key: 'findings', label: '发现', component: lazy(() => import('./FindingsTab')) },
  { key: 'intelligence', label: '任务情报', component: lazy(() => import('./IntelligenceTab')) },
  { key: 'retests', label: '复测', component: lazy(() => import('./RetestsTab')) },
  { key: 'traffic', label: '流量', component: lazy(() => import('../traffic/TrafficHistory')) },
  { key: 'files', label: '文件', component: lazy(() => import('./FilesTab')) },
  { key: 'assets', label: '测试资产', component: lazy(() => import('./AssetsTab')) },
  { key: 'asset-ops', label: '路径权限', component: lazy(() => import('./AssetOpsTab')) },
  { key: 'timeline', label: '攻击时间线', component: lazy(() => import('./AttackTimelineTab')) },
  { key: 'coverage', label: '资产覆盖图', component: lazy(() => import('./coverage/CoverageTab')) },
  { key: 'intercept', label: '拦截审批', component: lazy(() => import('./InterceptTab')) },
  { key: 'report', label: '报告', component: lazy(() => import('./ReportTab')) },
];

/** 解析 ?tab= 值:注册表内原样返回,未知/缺省回退 sessions。 */
export function resolveTaskTab(raw: string | null): string {
  return TASK_TABS.some((t) => t.key === raw) ? (raw as string) : 'sessions';
}
