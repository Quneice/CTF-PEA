import { useEffect, useState } from 'react';
import { Plus, RefreshCw, Server, Trash2 } from 'lucide-react';
import ConfirmDialog from '@/components/common/ConfirmDialog';
import Drawer from '@/components/common/Drawer';
import EmptyState from '@/components/common/EmptyState';
import Switch from '@/components/common/Switch';
import Tabs from '@/components/common/Tabs';
import type { McpServer } from '@/lib/types';
import { emptyDraft, serverToDraft, useMcpStore, type McpFormDraft, type McpTransport } from '@/stores/useMcpStore';
import { useToastStore } from '@/stores/useToastStore';

// MCP 服务器管理页(对照 up:web/src/app/(main)/system/mcp/page.tsx,478 行,语义对照不抄代码):
// - 卡片网格:新建卡 + 服务器卡(名称/传输类型徽标/启停开关/删除/工具数/agent 可见性勾选)
// - 抽屉:新建 = 配置表单;编辑 = 页签(配置 / 工具列表+刷新)
// - 传输类型:stdio 本地进程 / http Streamable HTTP / sse 旧版 SSE
//   (README:旧版 SSE 通常 GET /sse 建事件流,URL 填 /sse,请求头 Authorization=Bearer <token>;
//    http/sse 模式下「环境变量」文本框即请求头)
// - 可见性:POST /api/visibility/toggle(kind="mcp"),与 skills(T19)同系列端点

const TRANSPORT_OPTIONS: { value: McpTransport; label: string; hint: string }[] = [
  { value: 'stdio', label: 'stdio', hint: '本地子进程(命令 + 参数)' },
  { value: 'http', label: 'http', hint: 'Streamable HTTP(新版远程)' },
  { value: 'sse', label: 'sse', hint: '旧版 SSE 远程' },
];

const TRANSPORT_BADGE: Record<McpTransport, string> = {
  stdio: 'bg-slate-100 text-slate-500 dark:bg-slate-500/15 dark:text-slate-400',
  http: 'bg-emerald-100 text-emerald-700 dark:bg-emerald-500/15 dark:text-emerald-400',
  sse: 'bg-amber-100 text-amber-700 dark:bg-amber-500/15 dark:text-amber-400',
};

/** 服务器卡上的工具数文案(有缓存名称列表用之,否则提示未发现)。 */
function toolsText(count: number): string {
  return count > 0 ? `已缓存 ${count} 个工具` : '尚未发现工具';
}

export default function McpPage() {
  const push = useToastStore((s) => s.push);
  const {
    items,
    loading,
    error,
    agents,
    visibility,
    saving,
    tools,
    toolsLoading,
    toolOptions,
    toolOptionsLoading,
    refreshing,
    load,
    save,
    remove,
    toggleEnabled,
    loadTools,
    loadToolOptions,
    refreshTools,
    toggleVisibility,
  } = useMcpStore();

  // 编辑抽屉:null = 关闭;'new' = 新建;McpServer = 编辑
  const [editing, setEditing] = useState<McpServer | 'new' | null>(null);
  const [tab, setTab] = useState('config');
  const [draft, setDraft] = useState<McpFormDraft | null>(null);
  const [pendingDelete, setPendingDelete] = useState<McpServer | null>(null);

  useEffect(() => {
    void load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const toastError = (fallback: string) => push(useMcpStore.getState().error || fallback, 'error');

  const openNew = () => {
    setEditing('new');
    setDraft(emptyDraft());
    setTab('config');
  };

  const openEdit = (s: McpServer) => {
    setEditing(s);
    setDraft(serverToDraft(s));
    setTab('config');
    void loadTools(s.id);
    void loadToolOptions(s.id);
  };

  const closeDrawer = () => {
    setEditing(null);
    setDraft(null);
  };

  const patch = (p: Partial<McpFormDraft>) => setDraft((d) => (d ? { ...d, ...p } : d));

  const toggleToolFilter = (name: string) => {
    const cur = draft?.toolFilter ?? [];
    patch({ toolFilter: cur.includes(name) ? cur.filter((x) => x !== name) : [...cur, name] });
  };
  const allToolsSelected = !!draft && toolOptions.length > 0 && toolOptions.every((t) => (draft.toolFilter ?? []).includes(t.name));

  const handleSave = () => {
    if (!draft) return;
    void save(draft).then((ok) => {
      if (ok) {
        push(draft.id != null ? `已保存:${draft.name.trim()}` : `已添加:${draft.name.trim()}`, 'success');
        closeDrawer(); // save 内部已重拉列表
      } else toastError('保存失败');
    });
  };

  const handleRefresh = (id: number) => {
    void refreshTools(id).then((ok) => {
      if (ok) push(`工具已重新发现(${useMcpStore.getState().tools.length} 个)`, 'success');
      else toastError('工具发现失败');
    });
  };

  // 编辑抽屉打开的服务器(新建态为 null;工具页签仅在编辑态渲染)
  const editServer = editing && editing !== 'new' ? editing : null;

  const handleDelete = () => {
    const s = pendingDelete;
    setPendingDelete(null);
    if (!s) return;
    void remove(s.id).then((ok) => {
      if (ok) {
        push(`已删除:${s.name}`, 'success');
        if (editing && editing !== 'new' && editing.id === s.id) closeDrawer();
      } else toastError('删除失败');
    });
  };

  const handleToggleEnabled = (s: McpServer) => {
    void toggleEnabled(s).then((ok) => {
      if (ok) push(`已${s.enabled ? '停用' : '启用'}:${s.name}`, 'success');
      else toastError('开关更新失败');
    });
  };

  const handleToggleVisibility = (s: McpServer, agentId: string) => {
    void toggleVisibility(s.id, agentId).then((ok) => {
      if (ok) push('可见性已更新', 'success');
      else toastError('可见性更新失败');
    });
  };

  return (
    <div className="flex h-full min-h-0 w-full flex-col gap-2 p-2">
      {error && <p className="text-sm text-red-600 dark:text-red-400">{error}</p>}

      {/* 卡片网格:新建卡 + 服务器卡 */}
      {loading && items.length === 0 ? (
        <p className="text-sm text-slate-400 dark:text-slate-500">加载中…</p>
      ) : items.length === 0 ? (
        <EmptyState
          icon={Server}
          title="暂无 MCP 服务器"
          hint="接入 stdio 本地进程或 http/sse 远程服务;添加后立即做一次工具发现。"
          action={
            <button type="button" onClick={openNew} className="rounded-md bg-emerald-600 px-3 py-1.5 text-sm text-white hover:bg-emerald-500">
              添加 MCP 服务器
            </button>
          }
        />
      ) : (
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
          <button
            type="button"
            onClick={openNew}
            className="flex min-h-28 flex-col items-center justify-center gap-2 rounded-xl border border-dashed border-slate-300 text-slate-500 transition hover:bg-slate-50 dark:border-slate-700 dark:text-slate-400 dark:hover:bg-slate-800/50"
          >
            <Plus className="h-6 w-6" />
            <span className="text-sm">添加 MCP 服务器</span>
          </button>

          {items.map((s) => (
            <div
              key={s.id}
              role="button"
              tabIndex={0}
              onClick={() => openEdit(s)}
              onKeyDown={(e) => e.key === 'Enter' && openEdit(s)}
              className="flex cursor-pointer flex-col gap-3 rounded-xl border border-slate-200 p-4 transition hover:border-emerald-500/60 hover:shadow-sm dark:border-slate-800"
            >
              <div className="flex items-center gap-2">
                <Server className="h-4 w-4 shrink-0 text-slate-400 dark:text-slate-500" />
                <h2 className="min-w-0 flex-1 truncate text-sm font-semibold text-slate-800 dark:text-slate-100" title={s.name}>
                  {s.name}
                </h2>
                <span className={`shrink-0 rounded px-1.5 py-0.5 font-mono text-xs uppercase ${TRANSPORT_BADGE[s.transport]}`}>
                  {s.transport}
                </span>
                {/* 开关/删除在可点卡片上:各自吞掉冒泡,避免顺带打开编辑 */}
                <div className="flex shrink-0 items-center gap-1.5" onClick={(e) => e.stopPropagation()}>
                  <Switch checked={s.enabled} onChange={() => handleToggleEnabled(s)} />
                  <button
                    type="button"
                    aria-label={`删除 ${s.name}`}
                    onClick={() => setPendingDelete(s)}
                    className="rounded-md border border-slate-200 p-1 text-slate-400 hover:bg-slate-100 hover:text-red-500 dark:border-slate-800 dark:hover:bg-slate-800"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </button>
                </div>
              </div>
              <p className="text-xs text-slate-400 dark:text-slate-500">{toolsText(s.tools?.length ?? 0)}</p>
              {/* agent 可见性 */}
              <div className="grid gap-1.5" onClick={(e) => e.stopPropagation()}>
                <span className="text-xs text-slate-400 dark:text-slate-500">对以下 agent 可见</span>
                {agents.length === 0 ? (
                  <span className="text-xs text-slate-400 dark:text-slate-500">暂无 agent。</span>
                ) : (
                  <div className="flex flex-wrap gap-x-4 gap-y-1.5">
                    {agents.map((a) => (
                      <label key={a.id} className="flex items-center gap-1.5 text-sm text-slate-600 dark:text-slate-300">
                        <input
                          type="checkbox"
                          className="accent-emerald-600"
                          checked={(visibility[s.id] ?? []).includes(a.id)}
                          onChange={() => handleToggleVisibility(s, a.id)}
                        />
                        {a.name}
                      </label>
                    ))}
                  </div>
                )}
              </div>
            </div>
          ))}
        </div>
      )}

      {/* 编辑/新建抽屉 */}
      <Drawer open={editing !== null} onClose={closeDrawer} title={editing && editing !== 'new' ? editing.name : '添加 MCP 服务器'} width="34rem">
        {draft && (
          <div className="flex flex-col gap-4">
            {editing !== 'new' && (
              <Tabs
                tabs={[
                  { key: 'config', label: '配置' },
                  { key: 'tools', label: `工具${tools.length ? `(${tools.length})` : ''}` },
                ]}
                active={tab}
                onChange={setTab}
              />
            )}
            {tab === 'config' || editing === 'new' ? (
              <div className="flex flex-col gap-4">
                {/* 传输类型 */}
                <div className="grid gap-1.5">
                  <label className="text-xs text-slate-500 dark:text-slate-400">传输类型</label>
                  <div className="flex gap-2">
                    {TRANSPORT_OPTIONS.map((t) => (
                      <button
                        key={t.value}
                        type="button"
                        onClick={() => patch({ transport: t.value })}
                        className={`flex-1 rounded-md border px-2 py-1.5 font-mono text-sm transition ${
                          draft.transport === t.value
                            ? 'border-emerald-500 bg-emerald-50 text-emerald-700 dark:bg-emerald-500/10 dark:text-emerald-400'
                            : 'border-slate-300 text-slate-600 hover:bg-slate-100 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800'
                        }`}
                      >
                        {t.label}
                      </button>
                    ))}
                  </div>
                  <p className="text-xs text-slate-400 dark:text-slate-500">{TRANSPORT_OPTIONS.find((t) => t.value === draft.transport)?.hint}</p>
                </div>

                {/* 名称 */}
                <div className="grid gap-1.5">
                  <label className="text-xs text-slate-500 dark:text-slate-400">
                    名称<span className="text-red-500">*</span>
                  </label>
                  <input className="input" placeholder="filesystem" value={draft.name} onChange={(e) => patch({ name: e.target.value })} />
                </div>

                {draft.transport === 'stdio' ? (
                  <>
                    <div className="grid gap-1.5">
                      <label className="text-xs text-slate-500 dark:text-slate-400">
                        启动命令<span className="text-red-500">*</span>
                      </label>
                      <input className="input font-mono" placeholder="npx" value={draft.command} onChange={(e) => patch({ command: e.target.value })} />
                    </div>
                    <div className="grid gap-1.5">
                      <label className="text-xs text-slate-500 dark:text-slate-400">参数(空格分隔)</label>
                      <input
                        className="input font-mono"
                        placeholder="-y @modelcontextprotocol/server-filesystem /data"
                        value={draft.argsText}
                        onChange={(e) => patch({ argsText: e.target.value })}
                      />
                    </div>
                  </>
                ) : (
                  <div className="grid gap-1.5">
                    <label className="text-xs text-slate-500 dark:text-slate-400">
                      服务 URL<span className="text-red-500">*</span>
                    </label>
                    <input
                      className="input font-mono"
                      placeholder={draft.transport === 'sse' ? 'https://mcp.example.com/sse' : 'https://mcp.example.com/mcp'}
                      value={draft.url}
                      onChange={(e) => patch({ url: e.target.value })}
                    />
                    {draft.transport === 'sse' && (
                      <p className="text-xs leading-relaxed text-slate-400 dark:text-slate-500">
                        旧版 SSE 服务通常用 GET /sse 建立事件流,再经 /message?sessionId=… 收发 JSON-RPC;URL 填到 /sse 一段即可。
                      </p>
                    )}
                    <label className="flex items-center gap-2 text-sm text-slate-600 dark:text-slate-300">
                      <input type="checkbox" className="accent-emerald-600" checked={draft.insecure} onChange={(e) => patch({ insecure: e.target.checked })} />
                      跳过 TLS 证书校验(自签证书的内部服务)
                    </label>
                  </div>
                )}

                {/* env(远程模式即请求头) */}
                <div className="grid gap-1.5">
                  <label className="text-xs text-slate-500 dark:text-slate-400">
                    {draft.transport === 'stdio' ? '环境变量' : '请求头'}(每行 KEY=VALUE)
                  </label>
                  <textarea
                    className="input resize-none font-mono text-xs leading-relaxed"
                    rows={3}
                    placeholder={draft.transport === 'stdio' ? 'API_KEY=xxx\nFOO=bar' : 'Authorization=Bearer <token>'}
                    value={draft.envText}
                    onChange={(e) => patch({ envText: e.target.value })}
                  />
                </div>

                {/* 工具范围:该 MCP 服务只暴露勾选的工具;全不选=全部 */}
                <div className="grid gap-1.5 border-t border-slate-200 pt-3 dark:border-slate-800">
                  <div className="flex items-center justify-between gap-2">
                    <label className="text-xs text-slate-500 dark:text-slate-400">
                      工具范围 <span className="text-slate-400 dark:text-slate-500">(全不选=全部工具)</span>
                    </label>
                    <div className="flex items-center gap-2">
                      {editing !== 'new' && (
                        <button
                          type="button"
                          onClick={() => editServer && void loadToolOptions(editServer.id)}
                          disabled={toolOptionsLoading}
                          className="rounded-md border border-slate-300 px-2 py-1 text-xs text-slate-600 hover:bg-slate-100 disabled:opacity-50 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800"
                        >
                          {toolOptionsLoading ? '加载中…' : '刷新目录'}
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => patch({ toolFilter: allToolsSelected ? [] : toolOptions.map((t) => t.name) })}
                        disabled={toolOptions.length === 0}
                        className="rounded-md border border-slate-300 px-2 py-1 text-xs text-slate-600 hover:bg-slate-100 disabled:opacity-50 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800"
                      >
                        {allToolsSelected ? '清空' : '全选'}
                      </button>
                    </div>
                  </div>
                  {toolOptionsLoading ? (
                    <p className="text-xs text-slate-400 dark:text-slate-500">加载工具目录…</p>
                  ) : toolOptions.length === 0 ? (
                    <p className="text-xs text-slate-400 dark:text-slate-500">
                      {editing === 'new' ? '保存后可在此配置工具范围。' : '暂无工具目录;点「刷新目录」从服务端重新发现。'}
                    </p>
                  ) : (
                    <div className="max-h-52 overflow-auto rounded-md border border-slate-200 p-2 dark:border-slate-800">
                      <div className="grid gap-1.5 sm:grid-cols-2">
                        {toolOptions.map((t) => (
                          <label key={t.name} className="flex items-center gap-1.5 text-sm text-slate-600 dark:text-slate-300">
                            <input
                              type="checkbox"
                              className="accent-emerald-600"
                              checked={(draft.toolFilter ?? []).includes(t.name)}
                              onChange={() => toggleToolFilter(t.name)}
                            />
                            <code className="min-w-0 truncate font-mono text-xs" title={t.name}>{t.name}</code>
                          </label>
                        ))}
                      </div>
                    </div>
                  )}
                  <p className="text-xs leading-relaxed text-slate-400 dark:text-slate-500">
                    勾选的工具才会暴露给使用该 MCP 服务的 agent;全不选保持旧行为(全部工具)。
                  </p>
                </div>

                <div className="flex justify-end border-t border-slate-200 pt-3 dark:border-slate-800">
                  <button
                    type="button"
                    onClick={handleSave}
                    disabled={saving}
                    className="rounded-md bg-emerald-600 px-3 py-1.5 text-sm text-white hover:bg-emerald-500 disabled:opacity-50"
                  >
                    {saving ? '保存中…' : editing === 'new' ? '添加' : '保存'}
                  </button>
                </div>
              </div>
            ) : (
              /* 工具页签 */
              <div className="flex flex-col gap-3">
                <div className="flex items-center justify-between">
                  <span className="text-sm text-slate-400 dark:text-slate-500">{tools.length} 个工具</span>
                  <button
                    type="button"
                    onClick={() => editServer && handleRefresh(editServer.id)}
                    disabled={refreshing}
                    className="flex items-center gap-1.5 rounded-md border border-slate-300 px-2.5 py-1.5 text-sm text-slate-600 hover:bg-slate-100 disabled:opacity-50 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800"
                  >
                    <RefreshCw className={`h-3.5 w-3.5 ${refreshing ? 'animate-spin' : ''}`} />
                    {refreshing ? '发现中…' : '重新发现'}
                  </button>
                </div>
                {toolsLoading ? (
                  <p className="text-sm text-slate-400 dark:text-slate-500">加载中…</p>
                ) : tools.length === 0 ? (
                  <p className="text-sm text-slate-400 dark:text-slate-500">暂无缓存工具;点「重新发现」拉取。</p>
                ) : (
                  <div className="flex flex-col divide-y divide-slate-100 dark:divide-slate-800">
                    {tools.map((t) => (
                      <div key={t.name} className="py-2.5">
                        <code className="font-mono text-sm text-slate-800 dark:text-slate-100">{t.name}</code>
                        {t.description && <p className="mt-0.5 text-xs leading-relaxed text-slate-400 dark:text-slate-500">{t.description}</p>}
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )}
          </div>
        )}
      </Drawer>

      {/* 删除确认 */}
      <ConfirmDialog
        open={pendingDelete !== null}
        danger
        title={`删除 MCP 服务器「${pendingDelete?.name ?? ''}」`}
        message="删除后 agent 不再能调用它的工具;可见性配置一并清除,不可恢复。"
        onConfirm={handleDelete}
        onCancel={() => setPendingDelete(null)}
      />
    </div>
  );
}
