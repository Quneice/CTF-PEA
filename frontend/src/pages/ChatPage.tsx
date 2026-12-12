import { useCallback, useEffect, useMemo, useRef, useState, type UIEvent } from 'react';
import { useSearchParams } from 'react-router-dom';
import { Bot, ChevronDown, Link2, Zap } from 'lucide-react';
import ChatInput from '@/components/chat/ChatInput';
import ConversationList from '@/components/chat/ConversationList';
import MessageList from '@/components/chat/MessageList';
import SideQuestionWorkspace from '@/components/chat/SideQuestionWorkspace';
import TodoPopover from '@/components/chat/TodoPopover';
import Modal from '@/components/common/Modal';
import Popover from '@/components/common/Popover';
import Select from '@/components/common/Select';
import { CONV_LIST_POLL_MS, useChatStore } from '@/stores/useChatStore';
import { isChatSelectableAgent } from '@/stores/agents/agentsDomain';
import { api } from '@/lib/api';
import { buildFindingChatDraft } from '@/lib/findingChat';
import { useInflightStore } from '@/stores/useInflightStore';
import { useLlmSettingsStore } from '@/stores/useLlmSettingsStore';
import { useTasksStore, type TaskRow } from '@/stores/useTasksStore';
import { inflightStatusLine } from '@/lib/inflight';
import type { Activity } from '@/lib/types';

// chat 页:自由多会话对话(ChatGPT 式,server conversations 路由,cursor 轮询)。
// 薄壳三段:左栏会话列表(ConversationList)+ 右侧消息区(MessageList)+ 输入区(ChatInput)。
// - 草稿态:选 agent → 首条消息懒建会话(附件先建会话再上传,附件目录挂在会话下)
// - 会话态:头部(agent/运行中/侧问入口/Todo/token 统计)+ 消息流 + 输入区 + LLM 配置切换
// - 侧问:复用 T5 SideQuestionWorkspace,parent = /api/conversations/{id}
// 任务域对话(?task=)归 sessions tab,不在本页(Ruling-2)。

/** token 统计:完成轮 result 求和 + 进行中最新 usage 尾帧(与任务 console 同口径)。 */
function tokenTotals(messages: Activity[]) {
  let input = 0,
    output = 0,
    cache = 0;
  let liveI = 0,
    liveO = 0,
    liveC = 0;
  let turns = 0;
  for (const a of messages) {
    if (a.kind === 'result') {
      input += a.inputTokens ?? 0;
      output += a.outputTokens ?? 0;
      cache += a.cacheReadTokens ?? 0;
      liveI = liveO = liveC = 0;
    } else if (a.kind === 'usage') {
      turns += 1;
      liveI = a.inputTokens ?? 0;
      liveO = a.outputTokens ?? 0;
      liveC = a.cacheReadTokens ?? 0;
    }
  }
  const i = input + liveI,
    o = output + liveO,
    c = cache + liveC;
  return { turns, any: i + o + c > 0, i, o, c };
}

function fmtTokens(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(n >= 10_000_000 ? 0 : 1)}M`;
  if (n >= 1000) return `${(n / 1000).toFixed(n >= 10000 ? 0 : 1)}k`;
  return String(n);
}

/** 任务下拉行的紧凑标签:#id · 名称/描述前缀。 */
function taskLabel(t: TaskRow): string {
  const name = (t.name || t.description || t.goal || '').trim();
  return `#${t.id}${name ? ` · ${name.slice(0, 28)}` : ''}`;
}

export default function ChatPage() {
  const [params, setParams] = useSearchParams();
  const {
    conversations,
    agents,
    activeId,
    messages,
    running,
    sending,
    uploading,
    pendingAttachments,
    hasMore,
    loadingHistory,
    loadingMore,
    error,
  } = useChatStore();
  const loadConversations = useChatStore((s) => s.loadConversations);
  const loadAgents = useChatStore((s) => s.loadAgents);
  const open = useChatStore((s) => s.open);
  const closeActive = useChatStore((s) => s.closeActive);
  const close = useChatStore((s) => s.close);
  const send = useChatStore((s) => s.send);
  const stop = useChatStore((s) => s.stop);
  const createConversation = useChatStore((s) => s.createConversation);
  const uploadAttachments = useChatStore((s) => s.uploadAttachments);
  const updateProfile = useChatStore((s) => s.updateProfile);
  const loadEarlier = useChatStore((s) => s.loadEarlier);
  const setConversationTask = useChatStore((s) => s.setConversationTask);
  const profiles = useLlmSettingsStore((s) => s.profiles);
  const tasks = useTasksStore((s) => s.tasks);
  const tasksLoading = useTasksStore((s) => s.loading);

  const [input, setInput] = useState('');
  const [draftAgent, setDraftAgent] = useState('');
  const [draftTaskId, setDraftTaskId] = useState<number | null>(null);
  // 发送门禁:未绑定任务时必须先在弹窗选任务,绑定成功后继续本次发送。
  const [bindOpen, setBindOpen] = useState(false);
  const [bindTaskId, setBindTaskId] = useState<number | null>(null);
  const [bindBusy, setBindBusy] = useState(false);
  const [bindError, setBindError] = useState<string | null>(null);
  const pendingSendRef = useRef<((taskId: number) => Promise<boolean | void>) | null>(null);
  const restoredRef = useRef(false);

  // 挂载:agents/profiles/列表各拉一次 + 列表 2s 轮询;卸载关轮询(close 保留状态)
  useEffect(() => {
    void loadAgents();
    void loadConversations();
    void useLlmSettingsStore.getState().load();
    void useTasksStore.getState().load();
    const timer = setInterval(() => void loadConversations(), CONV_LIST_POLL_MS);
    return () => {
      clearInterval(timer);
      close();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // URL ?c=<id> 恢复选中(刷新回到原会话)。漏洞拉回(?finding=)必须新开会话,
  // 不能被 ?c= 或 store 里上一次的 activeId 拉回旧会话。
  useEffect(() => {
    if (restoredRef.current) return;
    restoredRef.current = true;
    if (params.get('finding')) return;
    const c = Number(params.get('c'));
    if (Number.isFinite(c) && c > 0 && useChatStore.getState().activeId !== c) void open(c);
    else if (useChatStore.getState().activeId != null) useChatStore.getState().resume();
    // 切页回来 store 保留了 activeId 与 running=true,但 close() 已停轮询(死区):
    // open() 被上面条件跳过 → resume() 重启轮询,UI 才能跟上 server 的 running 复位。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // 选中变化镜像进 URL(replace,不刷历史)
  useEffect(() => {
    const next = new URLSearchParams(params);
    if (activeId != null) next.set('c', String(activeId));
    else next.delete('c');
    setParams(next, { replace: true });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeId]);

  // 草稿 agent 默认选第一个(auto 通常在首);URL 预置的 agent 不在列表时同样回退
  useEffect(() => {
    if (agents.length === 0) return;
    if (!draftAgent || !agents.some((a) => a.key === draftAgent)) setDraftAgent(agents[0]!.key);
  }, [agents, draftAgent]);

  // 漏洞拉回(2026-12-04 finding-to-chat 设计):/chat?finding=&agent= 预填草稿,
  // 不自动发送。**始终新开一个草稿会话**——不把内容塞进上一次/正在运行的会话。
  // 详情里的 task_id 会预选为草稿的任务上下文(可在发送前改)。
  const prefillDone = useRef(false);
  useEffect(() => {
    if (prefillDone.current) return;
    const findingId = params.get('finding');
    if (!findingId) return;
    prefillDone.current = true;
    // 立即退出当前会话回到草稿态,避免预填内容落进正在运行的对话。
    closeActive();
    setDraftTaskId(null);
    const agentParam = params.get('agent');
    if (agentParam) setDraftAgent(agentParam);
    void (async () => {
      let name = '';
      let endpoint = '';
      let parameter = '';
      let findingTaskId: number | null = null;
      let draftAssets: Array<{ label: string; type: string }> = [];
      try {
        const f = await api<{
          name?: string;
          vuln_class?: string;
          endpoint?: string;
          parameter?: string;
          task_id?: string | number;
          assets?: Array<{ label?: string; type?: string }>;
        }>(`/api/exploration/findings/${findingId}`);
        name = f.name || f.vuln_class || '';
        endpoint = f.endpoint || '';
        parameter = f.parameter || '';
        const tid = Number(f.task_id);
        if (Number.isFinite(tid) && tid > 0) findingTaskId = tid;
        draftAssets = (f.assets ?? [])
          .filter((a) => typeof a?.label === 'string' && a.label)
          .map((a) => ({ label: a.label as string, type: typeof a.type === 'string' ? a.type : '' }));
      } catch {
        // 回退为仅提及 token 的草稿
      }
      setInput(buildFindingChatDraft(findingId, name, endpoint, parameter, draftAssets));
      if (findingTaskId != null) setDraftTaskId(findingTaskId);
      const next = new URLSearchParams(params);
      next.delete('finding');
      next.delete('agent');
      next.delete('c');
      setParams(next, { replace: true });
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [params]);

  const active = useMemo(() => conversations.find((c) => c.id === activeId) ?? null, [conversations, activeId]);
  const agent = agents.find((a) => a.key === active?.agentKey);
  const agentName = agent?.name || active?.agentKey || '';
  const chatAgents = useMemo(() => agents.filter(isChatSelectableAgent), [agents]);

  const latestTodoSeq = useMemo(() => {
    for (let i = messages.length - 1; i >= 0; i--) {
      const m = messages[i]!;
      if (m.kind === 'tool_use' && m.tool === 'TodoWrite') return m.seq;
    }
    return null;
  }, [messages]);
  const totals = useMemo(() => tokenTotals(messages), [messages]);

  // LLM 在途视图:running 期间订阅 /api/llm/inflight(1s 轮询,引用计数),
  // 把"处理中…"升级为「处理中 · 模型 · 生成中/连接中 · 已 Ns」——卡住时直接可见
  // 在不在干活、在调哪个模型。轮次间隙(无在途调用)回退朴素文案。
  const inflightCalls = useInflightStore((s) => s.calls);
  useEffect(() => {
    if (!running) return;
    useInflightStore.getState().acquire('chat');
    return () => useInflightStore.getState().release('chat');
  }, [running]);
  const runningHint = useMemo(
    () => (activeId != null ? inflightStatusLine(inflightCalls, `conv-${activeId}`, Date.now()) : null),
    [inflightCalls, activeId],
  );

  const fetchDetail = useCallback((seq: number) => useChatStore.getState().fetchDetail(seq), []);

  const selectConversation = useCallback(
    (id: number | null) => {
      if (id == null) {
        closeActive();
        setDraftTaskId(null);
        return;
      }
      if (id !== useChatStore.getState().activeId) void open(id);
      else useChatStore.getState().resume(); // 同一会话:若是「处理中…」死区则借此恢复轮询
    },
    [closeActive, open],
  );

  // 草稿:首条消息懒建会话(ChatGPT 式);附件需要会话目录 → 先建再传
  const pickFiles = async (files: File[]) => {
    if (files.length === 0) return;
    if (activeId == null) {
      if (!draftAgent) return;
      const c = await createConversation(draftAgent, '', null, draftTaskId);
      if (!c) return;
      setDraftTaskId(null);
      await open(c.id);
    }
    await uploadAttachments(files);
  };

  // 实际发送:草稿态用给定 taskId 懒建会话;会话态任务已在门禁里绑定。
  const performSend = async (taskId: number | null) => {
    if (activeId == null) {
      const text = input.trim();
      if (!text || !draftAgent) return;
      const c = await createConversation(draftAgent, '', null, taskId);
      if (!c) return;
      setDraftTaskId(null);
      await open(c.id);
      if (await send(text)) setInput('');
      return;
    }
    if (await send(input)) setInput('');
  };

  const askBind = (cont: (taskId: number) => Promise<boolean | void>) => {
    pendingSendRef.current = cont;
    setBindTaskId(null);
    setBindError(null);
    setBindOpen(true);
    void useTasksStore.getState().load();
  };

  const closeBind = () => {
    if (bindBusy) return;
    pendingSendRef.current = null;
    setBindOpen(false);
    setBindError(null);
  };

  const confirmBind = async () => {
    const cont = pendingSendRef.current;
    if (bindTaskId == null || !cont) return;
    setBindBusy(true);
    setBindError(null);
    try {
      const ok = await cont(bindTaskId);
      if (ok === false) {
        setBindError('绑定任务失败，请重试');
        return;
      }
      setBindOpen(false);
      pendingSendRef.current = null;
    } finally {
      setBindBusy(false);
    }
  };

  // 发送门禁:草稿态看 draftTaskId,会话态看会话行上的 taskId;
  // 未绑定 → 弹窗选任务,确认后绑定(草稿态随创建请求)再发送。
  const doSend = async () => {
    if (activeId == null) {
      const text = input.trim();
      if (!text || !draftAgent) return;
      if (draftTaskId != null) {
        await performSend(draftTaskId);
        return;
      }
      askBind(async (taskId) => {
        setDraftTaskId(taskId);
        await performSend(taskId);
        return true;
      });
      return;
    }
    if (active != null && active.taskId != null) {
      await performSend(null);
      return;
    }
    const convId = activeId;
    askBind(async (taskId) => {
      if (!(await setConversationTask(convId, taskId))) return false;
      await performSend(null);
      return true;
    });
  };

  // 顶部滚动到顶 → 向上翻一页更早历史(保持视觉位置不跳)
  const onScroll = (e: UIEvent<HTMLDivElement>) => {
    const el = e.currentTarget;
    if (el.scrollTop > 80 || !hasMore || loadingMore) return;
    const prevHeight = el.scrollHeight;
    void loadEarlier().then(() => {
      requestAnimationFrame(() => {
        el.scrollTop += el.scrollHeight - prevHeight;
      });
    });
  };

  const draftPane = (
    <>
      <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-2 px-4 text-center">
        <div className="flex h-12 w-12 items-center justify-center rounded-full bg-emerald-100 dark:bg-emerald-900/40">
          <Bot className="h-6 w-6 text-emerald-600 dark:text-emerald-400" />
        </div>
        <p className="text-sm font-medium text-slate-700 dark:text-slate-200">
          {draftAgent ? `与 ${agents.find((a) => a.key === draftAgent)?.name || draftAgent} 开始新对话` : '选择一个 Agent 开始新对话'}
        </p>
        <p className="max-w-md text-xs text-slate-400 dark:text-slate-500">
          首条消息发出前需绑定任务;绑定后,record_fact 等任务域工具可用,写回会进入该任务的探索图。
        </p>
      </div>
      <div className="flex shrink-0 items-center gap-2 border-t border-slate-200 px-3 py-2 dark:border-slate-800">
        <Bot className="h-4 w-4 shrink-0 text-slate-400" />
        <Select
          value={draftAgent}
          onChange={setDraftAgent}
          options={chatAgents.map((a) => ({ value: a.key, label: a.builtin ? a.name : `${a.name}(自定义)` }))}
          placeholder="选择 Agent"
        />
        <span className="flex min-w-0 items-center gap-1" title="发送前必须绑定任务；绑定后 record_fact 等任务域工具可用">
          <Link2 className="h-3.5 w-3.5 shrink-0 text-slate-400" />
          <span className="w-56">
            <Select
              value={draftTaskId != null ? String(draftTaskId) : ''}
              onChange={(v) => setDraftTaskId(v ? Number(v) : null)}
              options={[
                { value: '', label: '未绑定（发送时将提示）' },
                ...tasks.map((t) => ({ value: t.id, label: taskLabel(t) })),
                ...(draftTaskId != null && !tasks.some((t) => Number(t.id) === draftTaskId)
                  ? [{ value: String(draftTaskId), label: `#${draftTaskId}(任务未加载)` }]
                  : []),
              ]}
            />
          </span>
        </span>
        {error && <p className="min-w-0 flex-1 truncate text-right text-xs text-red-500">{error}</p>}
      </div>
      <ChatInput
        value={input}
        onChange={setInput}
        onSend={() => void doSend()}
        onStop={() => {}}
        running={false}
        disabled={!draftAgent || sending || uploading}
        placeholder="向新 Agent 发出第一条消息…"
        agents={agents}
        onPickFiles={(files) => void pickFiles(files)}
        uploading={uploading}
      />
    </>
  );

  const conversationPane = active && (
    <>
      {/* 头部:agent / 运行徽标 / 侧问 / token 统计 */}
      <div className="flex min-h-[2.75rem] shrink-0 flex-wrap items-center gap-2 border-b border-slate-200 px-4 py-2 dark:border-slate-800">
        <Bot className="h-4 w-4 shrink-0 text-slate-400" />
        <span className="max-w-48 min-w-0 truncate text-sm font-medium text-slate-700 dark:text-slate-200">
          {agentName}
        </span>
        <span className="hidden font-mono text-xs text-slate-400 sm:inline dark:text-slate-500">{active.agentKey}</span>
        <label
          className="flex min-w-0 items-center gap-1 text-xs text-slate-500 dark:text-slate-400"
          title="绑定任务后，record_fact / report_finding 等需要任务上下文的工具才可用"
        >
          <Link2 className="h-3.5 w-3.5 shrink-0 text-slate-400" />
          <select
            aria-label="会话所属任务"
            value={active.taskId != null ? String(active.taskId) : ''}
            onChange={(e) => {
              const v = e.target.value;
              void setConversationTask(active.id, v ? Number(v) : null);
            }}
            disabled={running}
            className="h-7 max-w-64 rounded-md border border-slate-300 bg-transparent px-1.5 py-0 text-xs text-slate-600 disabled:opacity-50 dark:border-slate-700 dark:text-slate-300"
          >
            <option value="">未绑定（发送时将提示）</option>
            {tasks.map((t) => (
              <option key={t.id} value={t.id}>
                {taskLabel(t)}
              </option>
            ))}
            {active.taskId != null && !tasks.some((t) => Number(t.id) === active.taskId) && (
              <option value={active.taskId}>#{active.taskId}(任务未加载)</option>
            )}
          </select>
        </label>
        {running && (
          <span className="inline-flex items-center gap-1 rounded bg-emerald-100 px-1.5 py-0.5 text-[10px] font-medium text-emerald-700 dark:bg-emerald-900/50 dark:text-emerald-300">
            <span className="h-1 w-1 animate-pulse rounded-full bg-emerald-500" />
            运行中
          </span>
        )}
        <SideQuestionWorkspace parent={`/api/conversations/${active.id}`} label={agentName} />
        <div className="ml-auto flex min-w-0 items-center justify-end gap-x-3 text-xs tabular-nums text-slate-400 dark:text-slate-500">
          {totals.turns > 0 && <span title="本轮运行模型调用次数">{totals.turns} 轮</span>}
          {totals.any && (
            <span className="min-w-0 truncate" title="输入 / cache / 输出 tokens">
              输入 {fmtTokens(totals.i)} · cache {fmtTokens(totals.c)} · 输出 {fmtTokens(totals.o)}
            </span>
          )}
        </div>
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto" onScroll={onScroll}>
        {hasMore && (
          <div className="pb-2 pt-2 text-center text-[11px] text-slate-400 dark:text-slate-500">
            {loadingMore ? '加载更早消息…' : '滚动到顶部加载更早消息'}
          </div>
        )}
        {loadingHistory && messages.length === 0 ? (
          <div className="flex h-full items-center justify-center text-sm text-slate-400 dark:text-slate-500">
            加载会话历史…
          </div>
        ) : (
          <MessageList
            messages={messages}
            running={running}
            runningHint={runningHint}
            agents={agents}
            fetchDetail={fetchDetail}
            emptyHint={`向 ${agentName} 发送消息开始对话`}
          />
        )}
      </div>

      {error && <p className="shrink-0 px-4 py-1 text-xs text-red-500">{error}</p>}

      <ChatInput
        value={input}
        onChange={setInput}
        onSend={() => void doSend()}
        onStop={() => void stop()}
        running={running}
        disabled={running || sending}
        stopDisabled={sending}
        placeholder={running ? '上一轮处理中…' : '输入消息…(@ 提及 Agent,Enter 发送)'}
        agents={agents}
        attachments={pendingAttachments}
        onRemoveAttachment={(path) =>
          useChatStore.setState({ pendingAttachments: pendingAttachments.filter((a) => a.path !== path) })
        }
        onPickFiles={(files) => void pickFiles(files)}
        uploading={uploading}
      />

      {/* 底行:LLM 配置切换(PATCH profile)+ 最新 Todo */}
      <div className="flex shrink-0 items-center justify-between border-t border-slate-200 px-3 py-1 dark:border-slate-800">
        <Popover
          trigger={
            <button
              type="button"
              disabled={running || sending}
              className="flex items-center gap-1 text-xs text-slate-500 hover:text-emerald-600 disabled:opacity-40 dark:text-slate-400 dark:hover:text-emerald-400"
            >
              <Zap className="h-3 w-3" />
              <span className="max-w-40 truncate">
                {active.llmProfileId
                  ? profiles.find((p) => Number(p.id) === active.llmProfileId)?.name || `配置 #${active.llmProfileId}`
                  : '默认配置'}
              </span>
              <ChevronDown className="h-3 w-3" />
            </button>
          }
        >
          <div className="max-h-64 w-64 overflow-auto py-1">
            <button
              type="button"
              onClick={() => void updateProfile(active.id, null)}
              className="block w-full px-3 py-1.5 text-left text-sm hover:bg-slate-100 dark:hover:bg-slate-800"
            >
              默认(跟随全局)
            </button>
            {profiles
              .filter((p) => p.format !== 'jev')
              .map((p) => (
                <button
                  key={p.id}
                  type="button"
                  onClick={() => void updateProfile(active.id, Number(p.id))}
                  className="block w-full px-3 py-1.5 text-left text-sm hover:bg-slate-100 dark:hover:bg-slate-800"
                >
                  {p.name}
                  <span className="block text-[11px] text-slate-400 dark:text-slate-500">
                    {p.format} · {p.model}
                  </span>
                </button>
              ))}
          </div>
        </Popover>
        <TodoPopover seq={latestTodoSeq} fetchDetail={fetchDetail} />
      </div>
    </>
  );

  return (
    <div className="flex h-full min-h-0 gap-2 p-2">
      {/* 左:会话列表 */}
      <aside className="flex w-72 shrink-0 flex-col overflow-hidden rounded-lg border border-slate-200 bg-white dark:border-slate-800 dark:bg-slate-900">
        <ConversationList onSelect={selectConversation} />
      </aside>
      {/* 右:草稿态 / 会话态 */}
      <section className="flex min-w-0 flex-1 flex-col overflow-hidden rounded-lg border border-slate-200 bg-white dark:border-slate-800 dark:bg-slate-900">
        {active ? conversationPane : draftPane}
      </section>

      {/* 发送门禁:未绑定任务时先选任务,确认后绑定并继续本次发送 */}
      <Modal open={bindOpen} onClose={closeBind} title="发送前绑定任务" width="28rem">
        <p className="text-sm text-slate-600 dark:text-slate-300">
          该会话尚未绑定任务。绑定后，record_fact、report_finding 等任务域工具才会写回任务的探索图。
        </p>
        <div className="mt-4">
          <label className="mb-1 block text-xs text-slate-500 dark:text-slate-400">绑定到任务</label>
          <select
            aria-label="选择要绑定的任务"
            className="input w-full"
            value={bindTaskId != null ? String(bindTaskId) : ''}
            onChange={(e) => setBindTaskId(e.target.value ? Number(e.target.value) : null)}
            disabled={bindBusy || tasksLoading}
          >
            <option value="">{tasksLoading ? '加载任务中…' : '选择任务'}</option>
            {tasks.map((t) => (
              <option key={t.id} value={t.id}>
                {taskLabel(t)}
              </option>
            ))}
          </select>
          {!tasksLoading && tasks.length === 0 && (
            <p className="mt-2 text-xs text-amber-600 dark:text-amber-400">
              暂无可绑定任务，请先在任务页创建任务后再发送。
            </p>
          )}
          {bindError && <p className="mt-2 text-xs text-red-500">{bindError}</p>}
        </div>
        <div className="mt-5 flex justify-end gap-2">
          <button
            type="button"
            onClick={closeBind}
            disabled={bindBusy}
            className="rounded-md border border-slate-300 px-3 py-1.5 text-sm text-slate-600 hover:bg-slate-100 disabled:opacity-50 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800"
          >
            取消
          </button>
          <button
            type="button"
            onClick={() => void confirmBind()}
            disabled={bindBusy || tasksLoading || bindTaskId == null || tasks.length === 0}
            className="rounded-md bg-emerald-600 px-3 py-1.5 text-sm text-white hover:bg-emerald-500 disabled:opacity-50"
          >
            绑定并发送
          </button>
        </div>
      </Modal>
    </div>
  );
}
