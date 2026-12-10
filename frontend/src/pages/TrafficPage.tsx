import TrafficHistory from '@/components/traffic/TrafficHistory';

// 全局流量页:列表/筛选/排序/详情/发 Repeater/删除全部在 TrafficHistory(无任务域)。
export default function TrafficPage() {
  return (
    <div className="flex h-full min-h-0 w-full flex-col gap-2 p-2">
      <TrafficHistory />
    </div>
  );
}
