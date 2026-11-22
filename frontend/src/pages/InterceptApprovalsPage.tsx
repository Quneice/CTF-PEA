import ApprovalRecords from '@/components/intercept/ApprovalRecords';

// 全局审批记录页:三视图(待审批/审批历史/筛选)。
// 对照上游 web/src/app/(main)/system/intercept/approvals/page.tsx 薄壳(6997a46);
// 无 taskId → 默认待审批视图,筛选(状态/来源/时间/搜索)在 ApprovalRecords 内。
export default function InterceptApprovalsPage() {
  return (
    <div className="mx-auto flex w-full max-w-7xl flex-col p-4 sm:p-6">
      <ApprovalRecords />
    </div>
  );
}
