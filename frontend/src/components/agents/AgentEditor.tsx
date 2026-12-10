import { Save } from 'lucide-react';
import EmptyState from '@/components/common/EmptyState';
import Select from '@/components/common/Select';
import Switch from '@/components/common/Switch';
import Tabs from '@/components/common/Tabs';
import PromptEditor from '@/components/agents/PromptEditor';
import TriggerList from '@/components/agents/TriggerList';
import { TRAFFIC_TOOL_KEYS, useAgentsStore, type AgentToolInfo } from '@/stores/useAgentsStore';
import { useToastStore } from '@/stores/useToastStore';
import type { AgentEditorDetail } from '@/stores/useAgentsStore';

// Agent 编辑器(列表抽屉与 /agents/detail 独立页共用)。对照上游 agent-editor.tsx(6997a46),
// 桌面版收敛为五个分区页签:
// - 提示词:主提示词编辑/变量注入预览/版本历史(components/agents/PromptEditor)
// - 收尾总结:per-run 收尾词 + 任务级超时收尾词(仅 worker/planner 展示,server task_timeout_wrapup_supported)
// - 触发器:仅自定义 agent(components/agents/TriggerList)
// - 可见性与工具:MCP / Skill / Tools 三个可见范围开关(可见性整体 PUT;工具走 PUT /tools/{key})
// - 高级配置:LLM 绑定(三态)+ 轮次/墙钟(mainagent/goals 不展示)+ 联网搜索/交互 shell(goals 不展示)
// 门控:traffic_search/traffic_get 受全局流量捕获开关;web_search 受全局联网搜索开关(上游语义)。

interface TabDef {
  key: string;
  label: string;
}

function buildTabs(isCustom: boolean): TabDef[] {
  const tabs: TabDef[] = [
    { key: 'prompt', label: '提示词' },
    { key: 'wrapup', label: '收尾总结' },
    { key: 'visibility', label: '可见性与工具' },
    { key: 'config', label: '高级配置' },
  ];
  if (isCustom) tabs.splice(2, 0, { key: 'triggers', label: '触发器' });
  return tabs;
}

export default function AgentEditor() {
  const push = useToastStore((s) => s.push);
  const {
    editorKey,
    detail,
    editorLoading,
    editorError,
    sectionBusy,
    error,
    wrapupDraft,
    wrapupTurnsDraft,
    taskTimeoutDraft,
    taskTimeoutTurnsDraft,
    configDraft,
    mcpServers,
    skills,
    tools,
    trafficCaptureOn,
    webSearchGlobalOn,
    setWrapupDraft,
    saveWrapup,
    resetWrapup,
    setTaskTimeoutDraft,
    saveTaskTimeoutWrapup,
    resetTaskTimeoutWrapup,
    setConfigDraft,
    saveConfig,
    setVisibility,
    toggleToolBinding,
    openEditor,
  } = useAgentsStore();

  const activeTab = useAgentsStore((s) => s.activeTab);
  const setActiveTab = useAgentsStore((s) => s.setActiveTab);

  if (!editorKey) {
    return <EmptyState title="未选择 agent" hint="从列表选择一个 agent 开始编辑" />;
  }
  if (editorLoading) {
    return <p className="p-6 text-center text-sm text-slate-500 dark:text-slate-400">加载 agent 详情…</p>;
  }
  if (editorError || !detail) {
    return (
      <div className="p-6">
        <EmptyState
          title="详情加载失败"
          hint={editorError ?? `未找到 agent:${editorKey}`}
          action={
            <button
              type="button"
              onClick={() => void openEditor(editorKey)}
              className="rounded-md bg-emerald-600 px-3 py-1.5 text-sm text-white hover:bg-emerald-500"
            >
              重试
            </button>
          }
        />
      </div>
    );
  }

  const tabs = buildTabs(!detail.agent.builtin);
  const showBudget = editorKey !== 'mainagent' && editorKey !== 'goals';
  const showFeatureFlags = editorKey !== 'goals';

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <Tabs tabs={tabs} active={activeTab} onChange={setActiveTab} />
      <div className="min-h-0 flex-1 overflow-y-auto p-4">
        {activeTab === 'prompt' && <PromptEditor />}
        {activeTab === 'wrapup' && (
          <WrapupSection
            detail={detail}
            busy={sectionBusy === 'wrapup'}
            error={sectionBusy == null ? error : null}
            wrapupDraft={wrapupDraft}
            wrapupTurnsDraft={wrapupTurnsDraft}
            taskTimeoutDraft={taskTimeoutDraft}
            taskTimeoutTurnsDraft={taskTimeoutTurnsDraft}
            setWrapupDraft={setWrapupDraft}
            saveWrapup={() => void saveWrapup().then((ok) => toastResult(push, ok, '收尾词已保存', '收尾词保存失败'))}
            resetWrapup={() => void resetWrapup().then((ok) => toastResult(push, ok, '已恢复内置默认收尾词', '恢复默认失败'))}
            setTaskTimeoutDraft={setTaskTimeoutDraft}
            saveTaskTimeout={() =>
              void saveTaskTimeoutWrapup().then((ok) => toastResult(push, ok, '任务超时收尾词已保存', '任务超时收尾词保存失败'))
            }
            resetTaskTimeout={() =>
              void resetTaskTimeoutWrapup().then((ok) => toastResult(push, ok, '已恢复内置默认任务超时收尾词', '恢复默认失败'))
            }
          />
        )}
        {activeTab === 'triggers' && <TriggerList />}
        {activeTab === 'visibility' && (
          <VisibilitySection
            detail={detail}
            mcpServers={mcpServers}
            skills={skills}
            tools={tools}
            trafficCaptureOn={trafficCaptureOn}
            onVisibility={(mcp, skill) =>
              void setVisibility(mcp, skill).then((ok) => toastResult(push, ok, '可见性已保存', '可见性保存失败'))
            }
            onToggleTool={(t) =>
              void toggleToolBinding(t).then((ok) => toastResult(push, ok, '工具绑定已更新', '工具绑定更新失败'))
            }
          />
        )}
        {activeTab === 'config' && (
          <ConfigSection
            detail={detail}
            showBudget={showBudget}
            showFeatureFlags={showFeatureFlags}
            webSearchGlobalOn={webSearchGlobalOn}
            draft={configDraft}
            busy={sectionBusy === 'config'}
            error={sectionBusy == null ? error : null}
            setDraft={setConfigDraft}
            save={() => void saveConfig().then((ok) => toastResult(push, ok, '配置已保存', '配置保存失败'))}
          />
        )}
      </div>
    </div>
  );
}

function toastResult(push: (m: string, k?: 'info' | 'success' | 'error') => void, ok: boolean, okMsg: string, failMsg: string) {
  if (ok) push(okMsg, 'success');
  else push(useAgentsStore.getState().error || failMsg, 'error');
}

// ---- 收尾总结分区 ----

interface WrapupSectionProps {
  detail: AgentEditorDetail;
  busy: boolean;
  error: string | null;
  wrapupDraft: string;
  wrapupTurnsDraft: string;
  taskTimeoutDraft: string;
  taskTimeoutTurnsDraft: string;
  setWrapupDraft: (text: string, turns?: string) => void;
  saveWrapup: () => void;
  resetWrapup: () => void;
  setTaskTimeoutDraft: (text: string, turns?: string) => void;
  saveTaskTimeout: () => void;
  resetTaskTimeout: () => void;
}

function WrapupSection(props: WrapupSectionProps) {
  const { detail } = props;
  return (
    <div className="flex flex-col gap-3">
      <p className="text-xs leading-relaxed text-slate-500 dark:text-slate-400">
        收尾词在 agent <b>步数耗尽或运行超时</b>时注入,用于约束总结与收尾行为;留空使用内置默认。
      </p>
      <div className="flex items-center gap-2 text-xs">
        <span className="text-slate-600 dark:text-slate-300">收尾词</span>
        {props.wrapupDraft.trim() ? (
          <span className="rounded bg-emerald-500/10 px-1.5 py-0 text-[10px] text-emerald-600 dark:text-emerald-400">已自定义</span>
        ) : (
          <span className="rounded border border-slate-300 px-1.5 py-0 text-[10px] text-slate-500 dark:border-slate-600 dark:text-slate-400">
            内置默认
          </span>
        )}
      </div>
      <textarea
        className="input font-mono text-xs leading-5"
        rows={10}
        value={props.wrapupDraft}
        placeholder={detail.wrapupDefault || '输入收尾提示词(留空=内置默认)'}
        onChange={(e) => props.setWrapupDraft(e.target.value)}
      />
      <label className="flex items-center gap-2 text-xs">
        <span className="shrink-0 text-slate-600 dark:text-slate-300">收尾阶段轮数</span>
        <input
          type="number"
          min={0}
          className="input w-28"
          value={props.wrapupTurnsDraft}
          onChange={(e) => props.setWrapupDraft(props.wrapupDraft, e.target.value)}
        />
        <span className="text-slate-400 dark:text-slate-500">0 = 用内置默认({detail.wrapupMaxTurnsDefault})</span>
      </label>
      <div className="flex flex-wrap items-center gap-2">
        <SectionButtons
          busy={props.busy}
          saveLabel="保存收尾词"
          resetLabel="恢复默认"
          onSave={props.saveWrapup}
          onReset={props.resetWrapup}
        />
        {props.error && <span className="text-sm text-red-500">{props.error}</span>}
      </div>
      {detail.wrapupDefault && (
        <div>
          <p className="mb-1 text-xs text-slate-500 dark:text-slate-400">内置默认收尾词</p>
          <pre className="max-h-40 overflow-y-auto whitespace-pre-wrap rounded-md border border-slate-200 bg-slate-50 p-2 text-xs text-slate-600 dark:border-slate-700 dark:bg-slate-800/60 dark:text-slate-300">
            {detail.wrapupDefault}
          </pre>
        </div>
      )}

      {/* 任务级超时收尾词(仅 worker/planner 有内置默认;server task_timeout_wrapup_supported 门控) */}
      {detail.taskTimeoutSupported && (
        <>
          <hr className="border-slate-200 dark:border-slate-800" />
          <p className="text-xs leading-relaxed text-slate-500 dark:text-slate-400">
            <b>任务级超时收尾词</b>:整个任务超时结束时对 worker/planner 注入,与上面的单次运行收尾词是两套配置;留空使用内置默认。
          </p>
          <div className="flex items-center gap-2 text-xs">
            <span className="text-slate-600 dark:text-slate-300">任务超时收尾词</span>
            {props.taskTimeoutDraft.trim() ? (
              <span className="rounded bg-emerald-500/10 px-1.5 py-0 text-[10px] text-emerald-600 dark:text-emerald-400">已自定义</span>
            ) : (
              <span className="rounded border border-slate-300 px-1.5 py-0 text-[10px] text-slate-500 dark:border-slate-600 dark:text-slate-400">
                内置默认
              </span>
            )}
          </div>
          <textarea
            className="input font-mono text-xs leading-5"
            rows={10}
            value={props.taskTimeoutDraft}
            placeholder={detail.taskTimeoutDefault || '输入任务超时收尾提示词(留空=内置默认)'}
            onChange={(e) => props.setTaskTimeoutDraft(e.target.value)}
          />
          <label className="flex items-center gap-2 text-xs">
            <span className="shrink-0 text-slate-600 dark:text-slate-300">收尾阶段轮数</span>
            <input
              type="number"
              min={0}
              className="input w-28"
              value={props.taskTimeoutTurnsDraft}
              onChange={(e) => props.setTaskTimeoutDraft(props.taskTimeoutDraft, e.target.value)}
            />
            <span className="text-slate-400 dark:text-slate-500">0 = 用内置默认({detail.taskTimeoutMaxTurnsDefault})</span>
          </label>
          <div className="flex flex-wrap items-center gap-2">
            <SectionButtons
              busy={props.busy}
              saveLabel="保存任务超时收尾词"
              resetLabel="恢复默认"
              onSave={props.saveTaskTimeout}
              onReset={props.resetTaskTimeout}
            />
          </div>
          {detail.taskTimeoutDefault && (
            <div>
              <p className="mb-1 text-xs text-slate-500 dark:text-slate-400">内置默认任务超时收尾词</p>
              <pre className="max-h-40 overflow-y-auto whitespace-pre-wrap rounded-md border border-slate-200 bg-slate-50 p-2 text-xs text-slate-600 dark:border-slate-700 dark:bg-slate-800/60 dark:text-slate-300">
                {detail.taskTimeoutDefault}
              </pre>
            </div>
          )}
        </>
      )}
    </div>
  );
}

// ---- 可见性与工具分区 ----

interface VisibilitySectionProps {
  detail: AgentEditorDetail;
  mcpServers: { id: number; name: string; transport: string; enabled?: boolean }[];
  skills: { name: string; description?: string }[];
  tools: AgentToolInfo[];
  trafficCaptureOn: boolean;
  onVisibility: (mcp: number[], skill: string[]) => void;
  onToggleTool: (tool: AgentToolInfo) => void;
}

function VisibilitySection(props: VisibilitySectionProps) {
  const { detail } = props;
  const mcpVisible = detail.visibility.mcp;
  const skillVisible = detail.visibility.skill;

  const toggleMcp = (id: number) => {
    const on = mcpVisible.includes(id);
    props.onVisibility(on ? mcpVisible.filter((x) => x !== id) : [...mcpVisible, id], skillVisible);
  };
  const toggleSkill = (name: string) => {
    const on = skillVisible.includes(name);
    props.onVisibility(mcpVisible, on ? skillVisible.filter((x) => x !== name) : [...skillVisible, name]);
  };

  return (
    <div className="flex flex-col gap-4">
      <p className="text-xs text-slate-500 dark:text-slate-400">
        勾选该 agent 可见的 MCP / Skill;内置工具按下方绑定开关(变更即时保存)。
      </p>

      <section>
        <p className="mb-1.5 text-xs text-slate-500 dark:text-slate-400">MCP 可见性</p>
        <div className="grid gap-2">
          {props.mcpServers.map((m) => (
            <label key={m.id} className="flex items-center gap-2 rounded-md border border-slate-200 p-2 text-sm dark:border-slate-800">
              <input type="checkbox" checked={mcpVisible.includes(m.id)} onChange={() => toggleMcp(m.id)} />
              {m.name}
              <span className="ml-auto text-xs text-slate-400 dark:text-slate-500">{m.transport}</span>
            </label>
          ))}
          {props.mcpServers.length === 0 && <span className="text-xs text-slate-400 dark:text-slate-500">尚未配置 MCP 服务</span>}
        </div>
      </section>

      <section>
        <p className="mb-1.5 text-xs text-slate-500 dark:text-slate-400">Skill 可见性</p>
        <div className="grid gap-2">
          {props.skills.map((s) => (
            <label key={s.name} className="flex items-center gap-2 rounded-md border border-slate-200 p-2 text-sm dark:border-slate-800">
              <input type="checkbox" checked={skillVisible.includes(s.name)} onChange={() => toggleSkill(s.name)} />
              <span className="font-mono text-xs">{s.name}</span>
              {s.description && <span className="ml-auto truncate text-xs text-slate-400 dark:text-slate-500">{s.description}</span>}
            </label>
          ))}
          {props.skills.length === 0 && <span className="text-xs text-slate-400 dark:text-slate-500">尚未安装技能</span>}
        </div>
      </section>

      <section>
        <p className="mb-1.5 text-xs text-slate-500 dark:text-slate-400">可见工具</p>
        <div className="grid gap-2">
          {props.tools.map((t) => {
            const isTraffic = TRAFFIC_TOOL_KEYS.has(t.key);
            const gated = isTraffic && !props.trafficCaptureOn;
            const bound = t.agents.includes(detail.agent.key);
            return (
              <label
                key={t.key}
                className={`flex items-center gap-2 rounded-md border border-slate-200 p-2 text-sm dark:border-slate-800 ${
                  gated ? 'opacity-60' : ''
                }`}
              >
                <input
                  type="checkbox"
                  checked={bound}
                  disabled={gated}
                  onChange={() => props.onToggleTool(t)}
                />
                <span className="font-mono text-xs">{t.key}</span>
                {isTraffic && (
                  <span className="rounded bg-sky-500/10 px-1 py-0 text-[9px] text-sky-600 dark:text-sky-400">流量</span>
                )}
                {!t.enabled && (
                  <span className="rounded border border-slate-300 px-1 py-0 text-[9px] text-red-500 dark:border-slate-600">
                    已禁用
                  </span>
                )}
                {gated ? (
                  <span className="ml-auto text-xs text-slate-400 dark:text-slate-500">需开启全局流量捕获</span>
                ) : (
                  t.description && (
                    <span className="ml-auto line-clamp-1 max-w-[55%] text-xs text-slate-400 dark:text-slate-500">
                      {t.description}
                    </span>
                  )
                )}
              </label>
            );
          })}
          {props.tools.length === 0 && <span className="text-xs text-slate-400 dark:text-slate-500">工具目录为空</span>}
        </div>
      </section>
    </div>
  );
}

// ---- 高级配置分区 ----

interface ConfigSectionProps {
  detail: AgentEditorDetail;
  showBudget: boolean;
  showFeatureFlags: boolean;
  webSearchGlobalOn: boolean;
  draft: {
    maxTurns: string;
    runSeconds: string;
    webSearch: boolean;
    interactiveShell: boolean;
    llmProfileId: string;
  };
  busy: boolean;
  error: string | null;
  setDraft: (patch: Partial<ConfigSectionProps['draft']>) => void;
  save: () => void;
}

function ConfigSection(props: ConfigSectionProps) {
  const { detail, draft } = props;
  const followLabel = '跟随任务/全局';
  const profileOptions = [
    { value: '', label: followLabel },
    ...detail.llmProfiles.map((p) => ({
      value: String(p.id),
      label: `${p.name}(${p.model}${p.isDefault ? ',默认' : ''})`,
    })),
  ];

  return (
    <div className="flex flex-col gap-3">
      <label className="flex flex-col gap-1 text-xs">
        <span className="text-slate-600 dark:text-slate-300">绑定模型(LLM 配置)</span>
        <div className="max-w-md">
          <Select value={draft.llmProfileId} onChange={(v) => props.setDraft({ llmProfileId: v })} options={profileOptions} />
        </div>
        <span className="text-slate-400 dark:text-slate-500">
          绑定后该 agent 固定使用此配置;跟随 = 按任务/会话 pin,再回退全局激活配置。
        </span>
      </label>

      {props.showBudget && (
        <div className="flex flex-wrap items-end gap-3">
          <label className="flex flex-col gap-1 text-xs">
            <span className="text-slate-600 dark:text-slate-300">单次最大轮数(0=不限)</span>
            <input
              type="number"
              min={0}
              className="input w-36"
              value={draft.maxTurns}
              onChange={(e) => props.setDraft({ maxTurns: e.target.value })}
            />
          </label>
          <label className="flex flex-col gap-1 text-xs">
            <span className="text-slate-600 dark:text-slate-300">运行墙钟上限(秒,0=不限)</span>
            <input
              type="number"
              min={0}
              className="input w-36"
              value={draft.runSeconds}
              onChange={(e) => props.setDraft({ runSeconds: e.target.value })}
            />
          </label>
        </div>
      )}

      {props.showFeatureFlags && (
        <div className="flex flex-col gap-3 border-t border-slate-200 pt-3 dark:border-slate-800">
          <div className="flex items-center gap-3">
            <Switch
              checked={draft.webSearch}
              disabled={!props.webSearchGlobalOn}
              onChange={(v) => props.setDraft({ webSearch: v })}
            />
            <div>
              <p className="text-sm">联网搜索</p>
              <p className="text-xs text-slate-400 dark:text-slate-500">
                {props.webSearchGlobalOn ? '该 agent 可在运行中发起网络搜索' : '全局联网搜索未开启,需先在系统设置中启用'}
              </p>
            </div>
          </div>
          <div className="flex items-center gap-3">
            <Switch checked={draft.interactiveShell} onChange={(v) => props.setDraft({ interactiveShell: v })} />
            <div>
              <p className="text-sm">交互式 Shell</p>
              <p className="text-xs text-slate-400 dark:text-slate-500">允许使用持久 PTY 会话工具族(保持会话状态的 shell)</p>
            </div>
          </div>
        </div>
      )}

      <div className="flex items-center gap-2 border-t border-slate-200 pt-3 dark:border-slate-800">
        <button
          type="button"
          onClick={props.save}
          disabled={props.busy}
          className="flex items-center gap-1.5 rounded-md bg-emerald-600 px-3 py-1.5 text-sm text-white hover:bg-emerald-500 disabled:opacity-50"
        >
          <Save className="h-4 w-4" /> {props.busy ? '保存中…' : '保存配置'}
        </button>
        {props.error && <span className="text-sm text-red-500">{props.error}</span>}
      </div>
      <p className="text-xs text-slate-400 dark:text-slate-500">
        保存后立即重建运行中的 agent 配置,对该 agent 后续运行生效。
      </p>
    </div>
  );
}

// ---- 复用按钮组 ----

function SectionButtons({
  busy,
  saveLabel,
  resetLabel,
  onSave,
  onReset,
}: {
  busy: boolean;
  saveLabel: string;
  resetLabel: string;
  onSave: () => void;
  onReset: () => void;
}) {
  return (
    <>
      <button
        type="button"
        onClick={onSave}
        disabled={busy}
        className="rounded-md bg-emerald-600 px-3 py-1.5 text-sm text-white hover:bg-emerald-500 disabled:opacity-50"
      >
        {busy ? '保存中…' : saveLabel}
      </button>
      <button
        type="button"
        onClick={onReset}
        disabled={busy}
        className="rounded-md border border-slate-300 px-3 py-1.5 text-sm text-slate-600 hover:bg-slate-100 disabled:opacity-50 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800"
      >
        {resetLabel}
      </button>
    </>
  );
}
