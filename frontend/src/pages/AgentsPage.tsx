import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { Bot, PencilLine, Plus, Trash2 } from 'lucide-react';
import AgentEditor from '@/components/agents/AgentEditor';
import ConfirmDialog from '@/components/common/ConfirmDialog';
import DebouncedSearch from '@/components/common/DebouncedSearch';
import Drawer from '@/components/common/Drawer';
import EmptyState from '@/components/common/EmptyState';
import Modal from '@/components/common/Modal';
import { AGENT_KEY_RE, filterAgents, useAgentsStore } from '@/stores/useAgentsStore';
import { useToastStore } from '@/stores/useToastStore';
import type { AgentProfile } from '@/lib/types';

// Agent 管理列表页。对照上游 web/src/app/(main)/system/agents/page.tsx(6997a46):
// 卡片网格(名称/key/内置·自定义/未启用徽章 + MCP·Skill·工具绑定计数 + 绑定模型徽章),
// 自定义 agent 悬浮显示删除;新建(key 校验小写字母开头/名称必填);点击卡片开编辑抽屉
// (AgentEditor 五分区)。上游卡片语义对齐;桌面版增加检索与深链详情页(/agents/detail?key=)。

function CountChip({ label, count }: { label: string; count?: number }) {
  return <span className="rounded border border-slate-200 px-1.5 py-0.5 dark:border-slate-700">{`${label} ${count ?? 0}`}</span>;
}

function AgentCard({
  agent,
  onOpen,
  onDelete,
}: {
  agent: AgentProfile;
  onOpen: () => void;
  onDelete: () => void;
}) {
  return (
    <div className="group relative flex flex-col gap-2 rounded-lg border border-slate-200 p-4 transition-colors hover:border-emerald-400/60 dark:border-slate-800 dark:hover:border-emerald-600/60">
      <button type="button" onClick={onOpen} className="flex flex-col gap-2 text-left">
        <div className="flex flex-wrap items-center gap-2">
          <Bot className="h-4 w-4 text-slate-400 dark:text-slate-500" />
          <span className="text-sm font-medium">{agent.name}</span>
          <span className="font-mono text-xs text-slate-400 dark:text-slate-500">{agent.key}</span>
          {agent.builtin ? (
            <span className="rounded bg-slate-100 px-1.5 py-0 text-[10px] text-slate-600 dark:bg-slate-800 dark:text-slate-300">
              内置
            </span>
          ) : (
            <span className="rounded border border-slate-300 px-1.5 py-0 text-[10px] text-slate-500 dark:border-slate-600 dark:text-slate-400">
              自定义
            </span>
          )}
          {!agent.enabled && (
            <span className="rounded border border-slate-300 px-1.5 py-0 text-[10px] text-red-500 dark:border-slate-600">
              未启用
            </span>
          )}
          <span
            className={`rounded px-1.5 py-0 text-[10px] ${
              agent.llmProfileId != null
                ? 'bg-emerald-500/10 text-emerald-600 dark:text-emerald-400'
                : 'bg-slate-100 text-slate-500 dark:bg-slate-800 dark:text-slate-400'
            }`}
            title={agent.llmProfileId != null ? `绑定 LLM 配置 #${agent.llmProfileId}` : '跟随任务/全局模型'}
          >
            {agent.llmProfileId != null ? `模型 #${agent.llmProfileId}` : '跟随全局'}
          </span>
        </div>
        <p className="line-clamp-2 min-h-8 text-xs text-slate-500 dark:text-slate-400">
          {agent.description || '(无描述)'}
        </p>
        <div className="flex flex-wrap gap-1.5 text-[10px] text-slate-500 dark:text-slate-400">
          <CountChip label="MCP" count={agent.mcpCount} />
          <CountChip label="Skill" count={agent.skillCount} />
          <CountChip label="工具" count={agent.toolCount} />
        </div>
      </button>
      {!agent.builtin && (
        <button
          type="button"
          title={`删除 ${agent.name}`}
          onClick={onDelete}
          className="absolute right-2 top-2 rounded p-1.5 text-slate-400 opacity-0 transition-opacity hover:bg-red-500/10 hover:text-red-500 group-hover:opacity-100 dark:text-slate-500 dark:hover:text-red-400"
        >
          <Trash2 className="h-3.5 w-3.5" />
        </button>
      )}
    </div>
  );
}

/** 新建 agent 弹窗(key 规则与 server reAgentKey 一致;成功后由 store 打开编辑抽屉)。 */
function CreateAgentDialog() {
  const push = useToastStore((s) => s.push);
  const { saving, create } = useAgentsStore();
  const [open, setOpen] = useState(false);
  const [key, setKey] = useState('');
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');

  const keyOk = AGENT_KEY_RE.test(key.trim());
  const canCreate = keyOk && name.trim().length > 0 && !saving;
  const error = useAgentsStore((s) => s.error);

  const handleCreate = () => {
    void create(key, name, description).then((newKey) => {
      if (newKey == null) {
        push(useAgentsStore.getState().error || '创建失败', 'error');
        return;
      }
      push(`已创建 ${newKey}`, 'success');
      setOpen(false);
      setKey('');
      setName('');
      setDescription('');
    });
  };

  return (
    <>
      <button
        type="button"
        onClick={() => setOpen(true)}
        className="flex items-center gap-1.5 rounded-md bg-emerald-600 px-3 py-1.5 text-sm text-white hover:bg-emerald-500"
      >
        <Plus className="h-4 w-4" /> 新建 Agent
      </button>
      <Modal open={open} onClose={() => setOpen(false)} title="新建自定义 Agent">
        <div className="grid gap-4">
          <div>
            <label className="mb-1 block text-xs text-slate-600 dark:text-slate-300" htmlFor="agent-create-key">
              Key
            </label>
            <input
              id="agent-create-key"
              className="input font-mono"
              placeholder="小写字母开头,小写字母/数字/下划线"
              value={key}
              onChange={(e) => setKey(e.target.value)}
            />
            {key.length > 0 && !keyOk && (
              <p className="mt-1 text-xs text-red-500">key 需小写字母开头,仅含小写字母/数字/下划线</p>
            )}
          </div>
          <div>
            <label className="mb-1 block text-xs text-slate-600 dark:text-slate-300" htmlFor="agent-create-name">
              名称
            </label>
            <input
              id="agent-create-name"
              className="input"
              placeholder="展示名称,如 侦察机器人"
              value={name}
              onChange={(e) => setName(e.target.value)}
            />
          </div>
          <div>
            <label className="mb-1 block text-xs text-slate-600 dark:text-slate-300" htmlFor="agent-create-desc">
              描述
            </label>
            <textarea
              id="agent-create-desc"
              className="input"
              rows={2}
              placeholder="该 agent 的职责说明(可选)"
              value={description}
              onChange={(e) => setDescription(e.target.value)}
            />
          </div>
          {error && open && <p className="text-sm text-red-500">{error}</p>}
          <div className="flex justify-end">
            <button
              type="button"
              onClick={handleCreate}
              disabled={!canCreate}
              className="rounded-md bg-emerald-600 px-3 py-1.5 text-sm text-white hover:bg-emerald-500 disabled:opacity-50"
            >
              {saving ? '创建中…' : '创建'}
            </button>
          </div>
        </div>
      </Modal>
    </>
  );
}

export default function AgentsPage() {
  const push = useToastStore((s) => s.push);
  const { items, loading, error, query, removingKey, editorKey, load, setQuery, remove, closeEditor } =
    useAgentsStore();

  const [confirmDeleteKey, setConfirmDeleteKey] = useState<string | null>(null);

  useEffect(() => {
    void load();
    // 从详情页/其它入口回来时不保留上次编辑态
    if (useAgentsStore.getState().editorKey != null) closeEditor();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const visibleItems = filterAgents(items, query);
  const confirmTarget = items.find((a) => a.key === confirmDeleteKey);
  const editing = items.find((a) => a.key === editorKey) ?? null;

  const handleDelete = () => {
    const key = confirmDeleteKey;
    setConfirmDeleteKey(null);
    if (!key) return;
    void remove(key).then((ok) => {
      if (!ok) {
        push(useAgentsStore.getState().error || '删除失败', 'error');
        return;
      }
      push('Agent 已删除', 'success');
    });
  };

  return (
    <div className="mx-auto flex w-full max-w-7xl flex-col gap-4 p-4 sm:p-6">
      {/* 标题行 */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2">
          <Bot className="h-5 w-5 text-slate-500 dark:text-slate-400" />
          <h1 className="text-lg font-semibold">Agent 管理</h1>
          <span className="rounded-full bg-slate-100 px-2 py-0.5 text-xs text-slate-600 dark:bg-slate-800 dark:text-slate-300">
            {items.length}
          </span>
        </div>
        <div className="flex items-center gap-2">
          <div className="w-56">
            <DebouncedSearch value={query} onChange={setQuery} onSearch={() => {}} placeholder="搜索 key / 名称 / 描述…" />
          </div>
          <CreateAgentDialog />
        </div>
      </div>

      {error && <p className="text-sm text-red-500">{error}</p>}
      {loading && items.length === 0 && (
        <p className="text-sm text-slate-500 dark:text-slate-400">加载 agent 列表…</p>
      )}
      {!loading && visibleItems.length === 0 && (
        <EmptyState
          icon={Bot}
          title={items.length === 0 ? '还没有 agent' : '无匹配结果'}
          hint={items.length === 0 ? '内置 agent 随服务端种子生成,也可创建自定义 agent' : '换个关键词试试'}
        />
      )}

      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
        {visibleItems.map((a) => (
          <AgentCard
            key={a.key}
            agent={a}
            onOpen={() => void useAgentsStore.getState().openEditor(a.key)}
            onDelete={() => setConfirmDeleteKey(a.key)}
          />
        ))}
      </div>

      {/* 编辑抽屉(点卡片打开;删除触发中禁止重复提交) */}
      <Drawer
        open={editorKey != null}
        onClose={closeEditor}
        title={editing ? `${editing.name} · ${editing.key}` : 'Agent 编辑'}
        width="46rem"
      >
        {removingKey === editorKey ? (
          <p className="text-sm text-slate-500 dark:text-slate-400">该 agent 正在删除…</p>
        ) : (
          <div className="flex min-h-[60vh] flex-col">
            {editing && (
              <div className="mb-2 flex items-center justify-between gap-2">
                <div className="flex flex-wrap items-center gap-2 text-xs text-slate-500 dark:text-slate-400">
                  {editing.builtin ? <span>内置 agent</span> : <span>自定义 agent</span>}
                  <span>·</span>
                  <span>{editing.description || '(无描述)'}</span>
                </div>
                <Link
                  to={`/agents/detail?key=${encodeURIComponent(editorKey ?? '')}`}
                  className="flex shrink-0 items-center gap-1 rounded-md border border-slate-300 px-2 py-1 text-xs text-slate-600 hover:bg-slate-100 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800"
                  title="在独立页打开"
                >
                  <PencilLine className="h-3.5 w-3.5" /> 独立页
                </Link>
              </div>
            )}
            <AgentEditor />
          </div>
        )}
      </Drawer>

      <ConfirmDialog
        open={confirmDeleteKey != null}
        title="删除 Agent"
        message={`确认删除自定义 agent「${confirmTarget?.name ?? confirmDeleteKey ?? ''}」?其提示词版本、触发器与可见性配置将一并清除。`}
        danger
        onConfirm={handleDelete}
        onCancel={() => setConfirmDeleteKey(null)}
      />
    </div>
  );
}
