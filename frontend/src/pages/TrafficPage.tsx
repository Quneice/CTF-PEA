import TrafficHistory from '@/components/traffic/TrafficHistory';

// 全局流量页:列表/筛选/排序/详情/发 Repeater/删除全部在 TrafficHistory(无任务域)。
export default function TrafficPage() {
  return (
    <div className="mx-auto flex w-full max-w-7xl flex-col p-4 sm:p-6">
      <TrafficHistory />
    </div>
  );
}
