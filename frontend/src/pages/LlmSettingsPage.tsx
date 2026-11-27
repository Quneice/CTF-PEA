import { useEffect, useState } from 'react';
import { Bot, CheckCircle2, Pencil, Plus, Trash2 } from 'lucide-react';
import DirectProviderCard from '@/components/llm/DirectProviderCard';
import ModelPoolCard from '@/components/llm/ModelPoolCard';
import RetryPolicyCard from '@/components/llm/RetryPolicyCard';
import ProfileForm from '@/components/settings/ProfileForm';
import Tabs from '@/components/common/Tabs';
import { useLlmSettingsStore, type LlmProfile } from '@/stores/useLlmSettingsStore';

// LLM 配置页:Phase 1 的 profile 列表(激活态标识)+ 新建/编辑/测试/激活/删除为基座,
// Task 24 吸收上游增量分区(不推翻基座):直连供应商配置(GET/POST /api/llm)、
// 模型池(GET/POST /api/llm/pool*/reset)、重试策略(GET/POST /api/llm/retry-policy)。
// 任务级 profile 链(llm_profile_ids,PUT /api/tasks/{id}/llm)属任务详情页
// (上游同款落位 function/tasks/detail),本页只在页脚提示,不重复编辑。
export default function LlmSettingsPage() {
  const { profiles, loading, error, load, activate, remove } = useLlmSettingsStore();
  const [formOpen, setFormOpen] = useState(false);
  const [editing, setEditing] = useState<LlmProfile | null>(null);
  const [tab, setTab] = useState('profiles');

  useEffect(() => {
    void load();
  }, [load]);

  return (
    <div className="flex h-full min-h-0 w-full flex-col gap-2 p-2">
      <div className="flex items-center justify-between">
        <h1 className="text-lg font-semibold">LLM 配置</h1>
        <button
          type="button"
          onClick={() => {
            setEditing(null);
            setFormOpen(true);
          }}
          className="flex items-center gap-1.5 rounded-md bg-emerald-600 px-3 py-1.5 text-sm text-white hover:bg-emerald-500"
        >
          <Plus className="h-4 w-4" />
          新建配置
        </button>
      </div>

      <Tabs
        tabs={[
          { key: 'profiles', label: '配置' },
          { key: 'pool', label: '模型池' },
          { key: 'retry', label: '重试策略' },
        ]}
        active={tab}
        onChange={setTab}
      />

      {tab === 'profiles' && (
        <div className="space-y-4">
          {error && <p className="text-sm text-red-500">{error}</p>}
          {loading && profiles.length === 0 ? (
            <div className="py-16 text-center text-sm text-slate-500">加载中…</div>
          ) : profiles.length === 0 ? (
            <div className="rounded-xl border border-dashed border-slate-300 p-10 text-center text-sm text-slate-500 dark:border-slate-700 dark:text-slate-400">
              <Bot className="mx-auto mb-2 h-8 w-8 opacity-40" />
              还没有 LLM 配置。配置后引擎才能驱动任务与对话。
            </div>
          ) : (
            <ul className="divide-y divide-slate-200 rounded-xl border border-slate-200 bg-white dark:divide-slate-800 dark:border-slate-800 dark:bg-slate-900">
              {profiles.map((p) => (
                <li key={p.id} className="flex items-center justify-between gap-3 px-4 py-3">
                  <div className="min-w-0">
                    <div className="flex items-center gap-2">
                      <span className="truncate text-sm font-medium">{p.name}</span>
                      {p.isDefault && (
                        <span className="flex items-center gap-1 rounded-full bg-emerald-500/10 px-2 py-0.5 text-xs text-emerald-600 dark:text-emerald-400">
                          <CheckCircle2 className="h-3 w-3" />
                          激活中
                        </span>
                      )}
                      {p.poolExclude && (
                        <span className="rounded-full bg-slate-500/10 px-2 py-0.5 text-xs text-slate-500 dark:text-slate-400">
                          排除轮询
                        </span>
                      )}
                    </div>
                    <p className="mt-0.5 truncate text-xs text-slate-500 dark:text-slate-400">
                      {p.model} · {p.format}
                      {p.baseUrl && ` · ${p.baseUrl}`}
                      {p.apiKeyHint && ` · ${p.apiKeyHint}`}
                      {!p.isDefault && !p.poolExclude && ` · 优先级 ${p.priority}`}
                    </p>
                  </div>
                  <div className="flex shrink-0 items-center gap-1">
                    {!p.isDefault && (
                      <button
                        type="button"
                        onClick={() => void activate(p.id)}
                        className="rounded-md border border-slate-300 px-2.5 py-1 text-xs text-slate-600 hover:bg-slate-100 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800"
                      >
                        激活
                      </button>
                    )}
                    <button
                      type="button"
                      title="编辑"
                      onClick={() => {
                        setEditing(p);
                        setFormOpen(true);
                      }}
                      className="rounded p-1.5 text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800"
                    >
                      <Pencil className="h-4 w-4" />
                    </button>
                    <button
                      type="button"
                      title="删除"
                      onClick={() => {
                        if (confirm(`确认删除配置「${p.name}」?`)) void remove(p.id);
                      }}
                      className="rounded p-1.5 text-slate-500 hover:bg-red-500/10 hover:text-red-500"
                    >
                      <Trash2 className="h-4 w-4" />
                    </button>
                  </div>
                </li>
              ))}
            </ul>
          )}

          <p className="px-1 text-xs text-slate-400 dark:text-slate-500">
            需要按任务定制模型链(失败降级顺序)时,在该任务的详情页「LLM 链」里配置;这里是全局配置。
          </p>

          {/* 吸收上游全局直连配置:不经 profile 的全局供应商/模型(test/models 同区) */}
          <DirectProviderCard />
        </div>
      )}

      {tab === 'pool' && <ModelPoolCard />}
      {tab === 'retry' && <RetryPolicyCard />}

      {formOpen && <ProfileForm editing={editing} onDone={() => setFormOpen(false)} />}
    </div>
  );
}
