import { useEffect, useMemo, useRef, useState } from 'react';
import { Bot, ChevronRight, ListChecks, MoreHorizontal, Pin, Plus, Square } from 'lucide-react';
import ConfirmDialog from '@/components/common/ConfirmDialog';
import DropdownMenu from '@/components/common/DropdownMenu';
import Select from '@/components/common/Select';
import { conversationIsPinned, useChatStore } from '@/stores/useChatStore';
import type { Conversation } from '@/lib/types';

// ConversationList — 左栏会话列表(T25 chat 升级;数据/动作走 useChatStore):
// - 新对话按钮(草稿态)、agent 过滤、计数与「多选」入口
// - 置顶会话平铺在最上(server 排序 pinned_at DESC),其余按 agent 分组(可折叠,本地记忆)
// - 行内:双击重命名(PATCH {title})、菜单置顶/取消置顶(PATCH {pinned})、删除
//   (DELETE,确认框)、运行徽标(列表接口 running)
// - 多选模式:勾选(全选/单选)→ 批量删除(POST /conversations/delete/batch,store 分块)
// 对照 up:chat/page.tsx ConversationItem/AgentGroupHeader;桌面收敛为单组件。

const LIST_PAGE = 100; // 一次渲染的行数上限(超出「加载更多」)
const COLLAPSED_KEY = 'ctf-pentest.chat.collapsed-agents';

function convDate(s: string): string {
  const d = new Date(s);
  return Number.isNaN(d.getTime())
    ? ''
    : d.toLocaleDateString('zh-CN', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' });
}

interface ConversationListProps {
  /** 选中会话;null = 新对话草稿态 */
  onSelect: (id: number | null) => void;
}

export default function ConversationList({ onSelect }: ConversationListProps) {
  const conversations = useChatStore((s) => s.conversations);
  const conversationsLoaded = useChatStore((s) => s.conversationsLoaded);
  const agents = useChatStore((s) => s.agents);
  const activeId = useChatStore((s) => s.activeId);
  const loadConversations = useChatStore((s) => s.loadConversations);
  const renameConversation = useChatStore((s) => s.renameConversation);
  const togglePinned = useChatStore((s) => s.togglePinned);
  const deleteConversation = useChatStore((s) => s.deleteConversation);
  const deleteConversations = useChatStore((s) => s.deleteConversations);

  const [agentFilter, setAgentFilter] = useState(''); // '' = 全部
  const [renamingId, setRenamingId] = useState<number | null>(null);
  const [renameText, setRenameText] = useState('');
  const cancelRename = useRef(false);
  const [selectionMode, setSelectionMode] = useState(false);
  const [selectedIds, setSelectedIds] = useState<Set<number>>(new Set());
  const [deleteId, setDeleteId] = useState<number | null>(null);
  const [batchConfirm, setBatchConfirm] = useState(false);
  const [visibleCount, setVisibleCount] = useState(LIST_PAGE);
  const [collapsed, setCollapsed] = useState<Set<string>>(new Set());

  // agent 折叠状态持久化(localStorage;损坏则全展开)
  useEffect(() => {
    try {
      const raw = localStorage.getItem(COLLAPSED_KEY);
      const keys = raw ? (JSON.parse(raw) as unknown) : null;
      if (Array.isArray(keys)) setCollapsed(new Set(keys.filter((k): k is string => typeof k === 'string')));
    } catch {
      /* 忽略 */
    }
  }, []);

  const toggleCollapsed = (key: string) => {
    setCollapsed((cur) => {
      const next = new Set(cur);
      if (!next.delete(key)) next.add(key);
      try {
        localStorage.setItem(COLLAPSED_KEY, JSON.stringify([...next]));
      } catch {
        /* 无 localStorage 环境 */
      }
      return next;
    });
  };

  const agentByKey = useMemo(() => new Map(agents.map((a) => [a.key, a])), [agents]);
  const filtered = useMemo(
    () => (agentFilter === '' ? conversations : conversations.filter((c) => c.agentKey === agentFilter)),
    [conversations, agentFilter],
  );
  const visible = filtered.slice(0, visibleCount);
  const pinned = visible.filter(conversationIsPinned);
  // 分组保持传入顺序(server updated_at DESC → 最近活跃组在前)
  const groups = useMemo(() => {
    const map = new Map<string, { key: string; name: string; rows: Conversation[] }>();
    for (const c of visible.filter((c) => !conversationIsPinned(c))) {
      let g = map.get(c.agentKey);
      if (!g) {
        g = { key: c.agentKey, name: agentByKey.get(c.agentKey)?.name || c.agentKey, rows: [] };
        map.set(c.agentKey, g);
      }
      g.rows.push(c);
    }
    return [...map.values()];
  }, [visible, agentByKey]);

  // 选中项随列表消亡清理
  useEffect(() => {
    setSelectedIds((cur) => {
      const live = new Set(conversations.map((c) => c.id));
      const next = new Set([...cur].filter((id) => live.has(id)));
      return next.size === cur.size ? cur : next;
    });
  }, [conversations]);

  const startRename = (c: Conversation) => {
    setRenamingId(c.id);
    setRenameText(c.title);
    cancelRename.current = false;
  };
  const commitRename = async () => {
    const id = renamingId;
    const title = renameText.trim();
    setRenamingId(null);
    if (id == null || !title || cancelRename.current) return;
    await renameConversation(id, title);
    void loadConversations();
  };

  const toggleSelected = (id: number, checked: boolean) => {
    setSelectedIds((cur) => {
      const next = new Set(cur);
      if (checked) next.add(id);
      else next.delete(id);
      return next;
    });
  };
  const allSelected = filtered.length > 0 && selectedIds.size === filtered.length;

  const confirmDelete = async () => {
    if (deleteId == null) return;
    const id = deleteId;
    setDeleteId(null);
    await deleteConversation(id);
    void loadConversations();
  };
  const confirmBatch = async () => {
    setBatchConfirm(false);
    const ids = [...selectedIds];
    const r = await deleteConversations(ids);
    if (r.failed.length === 0) {
      setSelectionMode(false);
      setSelectedIds(new Set());
    }
    void loadConversations();
  };

  const agentOptions = useMemo(() => {
    const counts = new Map<string, number>();
    for (const c of conversations) counts.set(c.agentKey, (counts.get(c.agentKey) ?? 0) + 1);
    const keys = new Set<string>([...agents.map((a) => a.key), ...counts.keys()]);
    return [
      { value: '', label: '全部 Agent' },
      ...[...keys]
        .sort((a, b) => (agentByKey.get(a)?.name || a).localeCompare(agentByKey.get(b)?.name || b, 'zh-CN'))
        .map((key) => ({ value: key, label: `${agentByKey.get(key)?.name || key}(${counts.get(key) ?? 0})` })),
    ];
  }, [conversations, agents, agentByKey]);

  const renderItem = (c: Conversation, showAgent: boolean) => {
    const agent = agentByKey.get(c.agentKey);
    const title = c.title || '新对话';
    const renaming = renamingId === c.id;
    return (
      <div
        key={c.id}
        className={`group flex min-w-0 items-center gap-1 rounded-md pr-1 ${
          activeId === c.id ? 'bg-emerald-50 dark:bg-emerald-900/20' : 'hover:bg-slate-100 dark:hover:bg-slate-800'
        }`}
      >
        {selectionMode && (
          <input
            type="checkbox"
            aria-label={`选择 ${title}`}
            checked={selectedIds.has(c.id)}
            onChange={(e) => toggleSelected(c.id, e.target.checked)}
            className="ml-1.5 h-3.5 w-3.5 shrink-0 accent-emerald-600"
          />
        )}
        {renaming ? (
          <input
            autoFocus
            value={renameText}
            aria-label="重命名会话"
            onChange={(e) => setRenameText(e.target.value)}
            onBlur={() => {
              if (!cancelRename.current) void commitRename();
            }}
            onKeyDown={(e) => {
              if (e.key === 'Enter') void commitRename();
              if (e.key === 'Escape') {
                e.preventDefault();
                cancelRename.current = true;
                setRenamingId(null);
              }
            }}
            className="mx-1 min-w-0 flex-1 rounded-md border border-emerald-400 px-2 py-1 text-sm outline-none dark:border-emerald-600 dark:bg-slate-800"
          />
        ) : (
          <button
            type="button"
            onClick={() => onSelect(c.id)}
            onDoubleClick={() => startRename(c)}
            title="双击重命名"
            className="min-w-0 flex-1 rounded-md px-2 py-1.5 text-left"
          >
            <span className="flex min-w-0 items-center gap-1.5">
              {conversationIsPinned(c) && <Pin className="h-3 w-3 shrink-0 text-emerald-500" aria-label="已置顶" />}
              <span className="min-w-0 truncate text-sm text-slate-700 dark:text-slate-200">{title}</span>
              {c.running && (
                <span
                  className="inline-flex shrink-0 items-center gap-1 rounded bg-emerald-100 px-1.5 py-0.5 text-[10px] font-medium text-emerald-700 dark:bg-emerald-900/50 dark:text-emerald-300"
                >
                  <Square className="h-2 w-2 fill-current" />
                  运行中
                </span>
              )}
            </span>
            <span className="mt-0.5 flex min-w-0 items-center gap-1 text-[11px] text-slate-400 dark:text-slate-500">
              {showAgent && (
                <>
                  <Bot className="h-3 w-3 shrink-0" />
                  <span className="min-w-0 truncate">{agent?.name || c.agentKey}</span>
                  <span className="shrink-0">·</span>
                </>
              )}
              {c.taskId != null && (
                <span
                  className="shrink-0 rounded bg-sky-100 px-1 text-[10px] text-sky-700 dark:bg-sky-900/50 dark:text-sky-300"
                  title={`绑定任务 #${c.taskId}`}
                >
                  任务 #{c.taskId}
                </span>
              )}
              <span className="shrink-0">{convDate(c.createdAt)}</span>
              <span className="shrink-0 opacity-60">#{c.id}</span>
            </span>
          </button>
        )}
        <DropdownMenu
          trigger={
            <button
              type="button"
              aria-label={`管理 ${title}`}
              className="shrink-0 rounded p-1 text-slate-400 opacity-0 transition-opacity hover:bg-slate-200 hover:text-slate-600 group-hover:opacity-100 dark:hover:bg-slate-700 dark:hover:text-slate-300"
            >
              <MoreHorizontal className="h-3.5 w-3.5" />
            </button>
          }
          items={[
            { key: 'rename', label: '重命名', onSelect: () => startRename(c) },
            {
              key: 'pin',
              label: conversationIsPinned(c) ? '取消置顶' : '置顶',
              onSelect: () => {
                void togglePinned(c.id, !conversationIsPinned(c));
                void loadConversations();
              },
            },
            { key: 'delete', label: '删除', danger: true, onSelect: () => setDeleteId(c.id) },
          ]}
        />
      </div>
    );
  };

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex shrink-0 flex-col gap-2 border-b border-slate-200 p-2 dark:border-slate-800">
        <button
          type="button"
          onClick={() => onSelect(null)}
          className="flex w-full items-center justify-center gap-1.5 rounded-lg bg-emerald-600 px-3 py-1.5 text-sm font-medium text-white hover:bg-emerald-500"
        >
          <Plus className="h-4 w-4" />
          新对话
        </button>
        <Select value={agentFilter} onChange={setAgentFilter} options={agentOptions} />
        {conversations.length > 0 &&
          (selectionMode ? (
            <div className="flex items-center gap-2 px-1">
              <input
                type="checkbox"
                aria-label="全选"
                checked={allSelected}
                onChange={(e) =>
                  setSelectedIds(e.target.checked ? new Set(filtered.map((c) => c.id)) : new Set())
                }
                className="h-3.5 w-3.5 accent-emerald-600"
              />
              <span className="min-w-0 flex-1 text-xs tabular-nums text-slate-500 dark:text-slate-400">
                已选 {selectedIds.size}
              </span>
              {selectedIds.size > 0 && (
                <button
                  type="button"
                  onClick={() => setBatchConfirm(true)}
                  className="shrink-0 rounded-md bg-red-600 px-2 py-1 text-xs text-white hover:bg-red-500"
                >
                  删除所选
                </button>
              )}
              <button
                type="button"
                onClick={() => {
                  setSelectionMode(false);
                  setSelectedIds(new Set());
                }}
                className="shrink-0 rounded-md px-2 py-1 text-xs text-slate-500 hover:bg-slate-100 dark:text-slate-400 dark:hover:bg-slate-800"
              >
                完成
              </button>
            </div>
          ) : (
            <div className="flex items-center gap-2 px-1">
              <span className="min-w-0 flex-1 text-xs tabular-nums text-slate-500 dark:text-slate-400">
                {conversations.length} 个对话
              </span>
              <button
                type="button"
                onClick={() => setSelectionMode(true)}
                disabled={filtered.length === 0}
                className="flex shrink-0 items-center gap-1 rounded-md px-2 py-1 text-xs text-slate-500 hover:bg-slate-100 disabled:opacity-40 dark:text-slate-400 dark:hover:bg-slate-800"
              >
                <ListChecks className="h-3.5 w-3.5" />
                多选
              </button>
            </div>
          ))}
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto p-2">
        {conversationsLoaded && filtered.length === 0 && (
          <p className="px-2 py-6 text-center text-xs text-slate-400 dark:text-slate-500">
            {agentFilter === '' ? '还没有对话,点「新对话」开始' : '该 Agent 暂无对话'}
          </p>
        )}
        {pinned.map((c) => renderItem(c, true))}
        {groups.map((g) => {
          const isCollapsed = collapsed.has(g.key);
          return (
            <div key={g.key}>
              <button
                type="button"
                onClick={() => toggleCollapsed(g.key)}
                aria-expanded={!isCollapsed}
                className="sticky top-0 z-10 mt-1 flex w-full min-w-0 items-center gap-1.5 rounded-md bg-white px-1.5 py-1 text-left text-[11px] font-medium text-slate-400 hover:bg-slate-50 dark:bg-slate-900 dark:text-slate-500 dark:hover:bg-slate-800"
              >
                <ChevronRight className={`h-3 w-3 shrink-0 transition-transform ${isCollapsed ? '' : 'rotate-90'}`} />
                <Bot className="h-3 w-3 shrink-0" />
                <span className="min-w-0 flex-1 truncate">{g.name}</span>
                <span className="shrink-0 tabular-nums opacity-60">{g.rows.length}</span>
              </button>
              {!isCollapsed && g.rows.map((c) => renderItem(c, false))}
            </div>
          );
        })}
        {visibleCount < filtered.length && (
          <button
            type="button"
            onClick={() => setVisibleCount((n) => n + LIST_PAGE)}
            className="mt-1 w-full rounded-md px-2 py-1.5 text-xs text-slate-500 hover:bg-slate-100 dark:text-slate-400 dark:hover:bg-slate-800"
          >
            加载更多
          </button>
        )}
      </div>

      {/* 单个删除确认 */}
      <ConfirmDialog
        open={deleteId != null}
        title={deleteId != null ? `删除「${conversations.find((c) => c.id === deleteId)?.title || `#${deleteId}`}」?` : ''}
        message="会话及其消息将被删除,不可恢复。"
        danger
        onConfirm={() => void confirmDelete()}
        onCancel={() => setDeleteId(null)}
      />
      {/* 批量删除确认 */}
      <ConfirmDialog
        open={batchConfirm}
        title={`删除所选 ${selectedIds.size} 个对话?`}
        message="所选会话及其消息将被删除,不可恢复。"
        danger
        onConfirm={() => void confirmBatch()}
        onCancel={() => setBatchConfirm(false)}
      />
    </div>
  );
}
