import ApprovalRecords from '@/components/intercept/ApprovalRecords';

// 拦截审批 tab:任务域 ApprovalRecords 薄封装。
// 对照上游 _tabs/intercept-tab.tsx(<ApprovalRecords key={taskId} taskId={taskId}/>,6997a46):
// key=taskId 保证切换任务时组件重挂载,审批 store 作用域随之重置到新任务。
export default function InterceptTab({ taskId }: { taskId: string }) {
  return <ApprovalRecords key={taskId} taskId={taskId} />;
}
