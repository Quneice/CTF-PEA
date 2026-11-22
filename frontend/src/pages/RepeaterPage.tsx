import RepeaterWorkbench from '@/components/repeater/RepeaterWorkbench';

// 请求重发工作台页:请求/响应双栏 + 发送历史(localStorage 恢复在 RepeaterWorkbench 内)。
export default function RepeaterPage() {
  return (
    <div className="mx-auto flex w-full max-w-7xl flex-col p-4 sm:p-6">
      <RepeaterWorkbench />
    </div>
  );
}
