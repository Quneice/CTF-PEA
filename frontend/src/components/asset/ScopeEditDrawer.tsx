import { useEffect, useState } from 'react';
import ScopeTextEditor from '@/components/asset/ScopeTextEditor';
import Drawer from '@/components/common/Drawer';
import type { ScopeRule } from '@/lib/companyScope';
import type { Company } from '@/lib/types';
import { useAssetsStore, type ScopeSaveResult, type ScopeWriteMode } from '@/stores/useAssetsStore';
import { useToastStore } from '@/stores/useToastStore';

// components/asset/ScopeEditDrawer.tsx — 公司范围编辑抽屉(新建公司 / 追加 / 覆盖三用)。
// 交互对照 up:assets/page.tsx(6997a46)的 CompanyDialog / AppendScopeDialog / EditScopeDialog:
// - 新建:名称 + 范围文本 → POST /api/companies {name, scope}(重名 409 抽屉内报错)
// - 追加:在既有规则后追加,不动已有规则 → POST /api/companies/{id}/scope(不带 reset)
// - 覆盖:整体替换该公司现有规则(慎用,琥珀提示)→ 同端点 body 带 reset:true
// 范围编辑复用 T10 的 ScopeTextEditor(逐行归类预览 + 保存后逐行成败回报);
// server 对追加/覆盖是"合法行落库、非法行回报"的批语义,一次提交即可拿到逐行成败,
// 无需像任务域那样逐条调用。保存全部成功才关抽屉,部分失败保持打开显示失败行。

interface ScopeEditDrawerProps {
  open: boolean;
  /** null = 新建公司;否则为该公司编辑范围 */
  company: Company | null;
  /** 追加 / 覆盖(新建时忽略) */
  mode: ScopeWriteMode;
  onClose: () => void;
  /** 全部保存成功后的父级回调(父级已统一重拉,这里只做提示挂钩) */
  onSaved?: () => void;
}

const MODE_TITLE: Record<ScopeWriteMode, string> = {
  append: '追加资产范围',
  replace: '覆盖资产范围',
};

export default function ScopeEditDrawer({ open, company, mode, onClose, onSaved }: ScopeEditDrawerProps) {
  const push = useToastStore((s) => s.push);
  const [name, setName] = useState('');
  const [draft, setDraft] = useState('');
  const [reason, setReason] = useState('');
  const [formError, setFormError] = useState<string | null>(null);

  // 打开时重置表单:覆盖模式回填现有规则(上游 savedScopeText 语义:取 raw 回填)
  useEffect(() => {
    if (!open) return;
    setName('');
    setDraft(company ? (company.scope ?? []).map((row) => row.raw.trim()).filter(Boolean).join('\n') : '');
    setReason('');
    setFormError(null);
  }, [open, company]);

  const handleSave = async (rules: ScopeRule[]): Promise<ScopeSaveResult> => {
    setFormError(null);
    const trimmedName = name.trim();
    if (!company && !trimmedName) {
      setFormError('请输入公司名称');
      return { added: 0, failed: [] };
    }
    try {
      const result = company
        ? await useAssetsStore.getState().saveCompanyScope(company.id, rules, mode, reason.trim())
        : await useAssetsStore.getState().createCompany(trimmedName, rules);
      if (result.failed.length === 0) {
        for (const warning of result.warnings ?? []) push(warning, 'info');
        push(company ? `已保存范围 ${result.added} 条` : `公司已创建,新增范围 ${result.added} 条`, 'success');
        setDraft('');
        onSaved?.();
        onClose();
      }
      return result;
    } catch (e) {
      setFormError(e instanceof Error ? e.message : '保存失败');
      return { added: 0, failed: [] };
    }
  };

  const title = company ? `${MODE_TITLE[mode]} · ${company.name}` : '新建公司';

  return (
    <Drawer open={open} onClose={onClose} title={title} width="34rem">
      <div className="space-y-4">
        <p className="text-sm text-slate-500 dark:text-slate-400">
          {!company
            ? '保存后按范围文本逐行自动归类:域名 → 根域名、IP / 网段、ICP 备案、其余按关键词。'
            : mode === 'append'
              ? '在该公司现有范围规则后追加,不会改动已生效的规则。'
              : '用下方文本整体替换该公司现有的全部范围规则,请谨慎操作。'}
        </p>

        {!company && (
          <div className="space-y-1">
            <label htmlFor="company-name" className="text-sm font-medium text-slate-700 dark:text-slate-200">
              公司名称
            </label>
            <input
              id="company-name"
              type="text"
              className="input"
              value={name}
              placeholder="如:Acme Corp"
              onChange={(e) => setName(e.target.value)}
            />
          </div>
        )}

        {company && mode === 'replace' && (
          <p role="note" className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-700 dark:border-amber-900 dark:bg-amber-950/40 dark:text-amber-400">
            覆盖会先清空该公司现有规则再写入下方文本;下方已回填当前规则,删行即删规则。
          </p>
        )}

        <ScopeTextEditor value={draft} onSave={handleSave} saveLabel={company ? '保存范围' : '创建公司'} />

        {company && (
          <div className="space-y-1">
            <label htmlFor="company-scope-reason" className="text-sm font-medium text-slate-700 dark:text-slate-200">
              变更备注(可选)
            </label>
            <input
              id="company-scope-reason"
              type="text"
              className="input"
              value={reason}
              placeholder="记录本次范围变更的原因"
              onChange={(e) => setReason(e.target.value)}
            />
          </div>
        )}

        {formError && (
          <p role="alert" className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-600 dark:border-red-900 dark:bg-red-950 dark:text-red-400">
            {formError}
          </p>
        )}
      </div>
    </Drawer>
  );
}
