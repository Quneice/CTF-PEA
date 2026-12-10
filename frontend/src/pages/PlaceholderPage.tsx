import { Construction } from 'lucide-react';
import EmptyState from '@/components/common/EmptyState';

interface PlaceholderPageProps {
  /** 页面名,作为空态提示行显示 */
  label?: string;
}

/** Phase 2 占位页:尚未挂接的上游页面路径先统一渲染"建设中"空态,后续任务逐个替换。 */
export default function PlaceholderPage({ label }: PlaceholderPageProps) {
  return (
    <div className="flex h-full items-center justify-center p-6">
      <EmptyState icon={Construction} title="建设中" hint={label} />
    </div>
  );
}
