import IntelligencePanel from '@/components/intelligence/IntelligencePanel';
import type { TaskTabProps } from '@/components/task/tabRegistry';

// 任务情报 tab:参数化 IntelligencePanel 的 task 源接线(资产库 Task 17 复用 asset 源)。
export default function IntelligenceTab({ taskId }: TaskTabProps) {
  return <IntelligencePanel source={{ type: 'task', id: Number(taskId) }} />;
}
