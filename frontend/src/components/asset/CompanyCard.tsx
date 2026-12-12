import { useNavigate } from 'react-router-dom';
import { Bug, Pencil, Plus, Trash2 } from 'lucide-react';
import type { Company } from '@/lib/types';
import type { ScopeWriteMode } from '@/stores/useAssetsStore';

// components/asset/CompanyCard.tsx — 公司管理卡(资产库公司页签)。
// 语义对照 up:assets/page.tsx(6997a46)公司表格行:头像(logo 缺省用名称首字母)、
// 资产数、范围规则徽章(raw 展示)、操作:查看漏洞 / 追加范围 / 覆盖范围 / 删除。
// 桌面版改为卡片栅格;删除确认(含"连带删除资产"勾选)由页面统一承载。

/** 范围徽章最多展示条数,超出折叠为 +N(上千条规则不撑爆卡片)。 */
const MAX_SCOPE_CHIPS = 8;

function CompanyAvatar({ name, logo }: { name: string; logo?: string }) {
  const initial = (name.trim()[0] ?? '?').toUpperCase();
  return logo ? (
    <img src={logo} alt="" className="h-8 w-8 shrink-0 rounded-full border border-slate-200 object-cover dark:border-slate-700" />
  ) : (
    <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-emerald-100 text-sm font-semibold text-emerald-700 dark:bg-emerald-900/60 dark:text-emerald-300">
      {initial}
    </span>
  );
}

function ScopeChip({ text }: { text: string }) {
  return (
    <span className="max-w-full truncate rounded border border-slate-200 bg-slate-50 px-1.5 py-0.5 font-mono text-[11px] text-slate-600 dark:border-slate-700 dark:bg-slate-800/60 dark:text-slate-300">
      {text}
    </span>
  );
}

interface CompanyCardProps {
  company: Company;
  /** 打开范围编辑抽屉(company + 追加/覆盖模式) */
  onEditScope: (company: Company, mode: ScopeWriteMode) => void;
  /** 请求删除(确认弹窗由页面承载) */
  onDelete: (company: Company) => void;
}

/** 公司管理卡:头像 + 名称 + 资产数 + 范围规则徽章 + 查看漏洞/追加/覆盖/删除操作。 */
export default function CompanyCard({ company, onEditScope, onDelete }: CompanyCardProps) {
  const navigate = useNavigate();
  const chips = (company.scope ?? []).map((row) => row.raw.trim()).filter(Boolean);
  const overflow = chips.length - MAX_SCOPE_CHIPS;

  return (
    <div className="flex flex-col gap-3 rounded-xl border border-slate-200 p-4 dark:border-slate-800">
      <div className="flex items-center gap-2.5">
        <CompanyAvatar name={company.name} logo={company.logo} />
        <div className="min-w-0 flex-1">
          <p className="truncate text-sm font-semibold text-slate-800 dark:text-slate-100" title={company.name}>
            {company.name}
          </p>
          <p className="text-xs tabular-nums text-slate-500 dark:text-slate-400">{company.assetCount} 项资产</p>
        </div>
      </div>

      <div className="min-h-[1.75rem]">
        {chips.length === 0 ? (
          <p className="text-xs text-slate-400 dark:text-slate-500">尚未配置范围规则</p>
        ) : (
          <div className="flex flex-wrap gap-1">
            {chips.slice(0, MAX_SCOPE_CHIPS).map((text, i) => (
              <ScopeChip key={`${text}-${i}`} text={text} />
            ))}
            {overflow > 0 && (
              <span className="self-center text-xs text-slate-400 dark:text-slate-500" title={`另有 ${overflow} 条规则`}>
                +{overflow}
              </span>
            )}
          </div>
        )}
      </div>

      <div className="flex items-center gap-1.5 border-t border-slate-100 pt-3 dark:border-slate-800">
        <button
          type="button"
          className="inline-flex items-center gap-1 rounded-md border border-slate-300 px-2 py-1 text-xs text-slate-600 hover:bg-slate-100 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800"
          onClick={() => navigate(`/findings?company=${company.id}`)}
        >
          <Bug className="h-3 w-3" />
          漏洞
        </button>
        <button
          type="button"
          className="inline-flex items-center gap-1 rounded-md border border-slate-300 px-2 py-1 text-xs text-slate-600 hover:bg-slate-100 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800"
          onClick={() => onEditScope(company, 'append')}
        >
          <Plus className="h-3 w-3" />
          追加范围
        </button>
        <button
          type="button"
          className="inline-flex items-center gap-1 rounded-md border border-slate-300 px-2 py-1 text-xs text-slate-600 hover:bg-slate-100 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800"
          onClick={() => onEditScope(company, 'replace')}
        >
          <Pencil className="h-3 w-3" />
          覆盖范围
        </button>
        <button
          type="button"
          aria-label={`删除公司 ${company.name}`}
          title={`删除公司 ${company.name}`}
          className="ml-auto rounded-md p-1.5 text-slate-400 hover:bg-red-50 hover:text-red-600 dark:hover:bg-red-950/40 dark:hover:text-red-400"
          onClick={() => onDelete(company)}
        >
          <Trash2 className="h-3.5 w-3.5" />
        </button>
      </div>
    </div>
  );
}
