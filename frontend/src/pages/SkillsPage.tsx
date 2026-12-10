import { useEffect, useRef, useState } from 'react';
import { Plus, Upload } from 'lucide-react';
import ConfirmDialog from '@/components/common/ConfirmDialog';
import Drawer from '@/components/common/Drawer';
import Popover from '@/components/common/Popover';
import Tabs from '@/components/common/Tabs';
import SkillFileEditor from '@/components/skills/SkillFileEditor';
import SkillTree from '@/components/skills/SkillTree';
import { CheckboxRow, SkillDetail, SkillsOverview, missingTrigger } from '@/components/skills/SkillPanels';
import { formatDate } from '@/lib/formatters';
import { PHASE_FILTERS } from '@/lib/skillPhases';
import type { SkillCreateDraft } from '@/stores/useSkillsStore';
import { filterSkillsByPhase, useSkillsStore } from '@/stores/useSkillsStore';
import { useToastStore } from '@/stores/useToastStore';

// 技能文件管理页(对照 up:web/src/app/(main)/system/skills/page.tsx,1336 行):
// - 左栏:新建技能 / 上传 zip(409 已存在 → 确认后 overwrite 重传)/ 目录树(SkillTree)
// - 右栏:未选中 = 库总览(SkillsOverview);选中技能 = 详情(SkillDetail);
//   选中文件 = textarea 编辑器(SkillFileEditor)
// - 缺口清单:agent 点名调用但不存在的技能(missing)—— 该补哪些技能的依据
// 桌面事实:skills 数据在后端数据目录 skills/ 下(首启解压),页面只展示服务端回传内容;
// zip 上传由服务端解压,页面不感知绝对路径。

const EMPTY_DRAFT: SkillCreateDraft = {
  name: '',
  description: '',
  license: '',
  compatibility: '',
  mcps: [],
  instructions: '',
  visibility: [],
};

type PendingDelete = { kind: 'skill'; name: string } | { kind: 'path'; skill: string; path: string } | null;

export default function SkillsPage() {
  const push = useToastStore((s) => s.push);
  const {
    items,
    loading,
    error,
    missing,
    agents,
    mcpNames,
    visibility,
    selectedSkill,
    selectedPath,
    usageCalls,
    usageLoading,
    uploading,
    load,
    select,
    createSkill,
    uploadZip,
    deleteSkill,
    createDir,
    createFile,
    deletePath,
    toggleSkillMcp,
    toggleVisibility,
  } = useSkillsStore();

  // 新建技能抽屉
  const [createOpen, setCreateOpen] = useState(false);
  const [tab, setTab] = useState('basic');
  const [draft, setDraft] = useState<SkillCreateDraft>(EMPTY_DRAFT);
  const [creating, setCreating] = useState(false);
  /** 阶段过滤:""=全部;其余按 skill.phases 包含关系过滤。 */
  const [phaseFilter, setPhaseFilter] = useState('');

  // 删除确认 / 覆盖上传确认
  const [pendingDelete, setPendingDelete] = useState<PendingDelete>(null);
  const [overwriteFile, setOverwriteFile] = useState<File | null>(null);
  const uploadRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    void load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const selectedMeta = selectedSkill ? (items.find((s) => s.name === selectedSkill) ?? null) : null;
  const shownSkills = filterSkillsByPhase(items, phaseFilter);

  const toastError = (fallback: string) => push(useSkillsStore.getState().error || fallback, 'error');

  const handleCreateEntry = (skill: string, path: string, kind: 'file' | 'dir') => {
    const run = kind === 'dir' ? createDir(skill, path) : createFile(skill, path);
    void run.then((ok) => {
      if (ok) push(kind === 'dir' ? `目录已创建:${path}` : `文件已创建:${path}`, 'success');
      else toastError(kind === 'dir' ? '目录创建失败' : '文件创建失败');
    });
  };

  const handleDelete = () => {
    const p = pendingDelete;
    setPendingDelete(null);
    if (!p) return;
    const run = p.kind === 'skill' ? deleteSkill(p.name) : deletePath(p.skill, p.path);
    void run.then((ok) => {
      if (ok) push(p.kind === 'skill' ? `技能已删除:${p.name}` : `已删除:${p.path}`, 'success');
      else toastError('删除失败');
    });
  };

  const handleUploadPick = (files: FileList | null) => {
    const f = files?.[0];
    if (uploadRef.current) uploadRef.current.value = ''; // 同名文件可重复选择
    if (!f) return;
    void uploadZip(f, false).then((r) => {
      if (r.ok) push(`已安装技能「${r.name}」(${r.files} 个文件)`, 'success');
      else if (r.conflict) setOverwriteFile(f);
      else push(r.error, 'error');
    });
  };

  const handleOverwrite = () => {
    const f = overwriteFile;
    setOverwriteFile(null);
    if (!f) return;
    void uploadZip(f, true).then((r) => {
      if (r.ok) push(`已覆盖安装技能「${r.name}」(${r.files} 个文件)`, 'success');
      else push(r.error, 'error');
    });
  };

  const handleCreateSkill = () => {
    setCreating(true);
    void createSkill(draft).then((ok) => {
      setCreating(false);
      if (ok) {
        push(`技能已创建:${draft.name.trim()}`, 'success');
        setCreateOpen(false);
        setDraft(EMPTY_DRAFT);
        setTab('basic');
      } else toastError('技能创建失败');
    });
  };

  const toggleDraftItem = (field: 'mcps' | 'visibility', v: string) => {
    setDraft((d) => {
      const cur = d[field] ?? [];
      return { ...d, [field]: cur.includes(v) ? cur.filter((x) => x !== v) : [...cur, v] };
    });
  };

  const tabs = [
    { key: 'basic', label: '基本信息' },
    { key: 'mcp', label: `关联 MCP${(draft.mcps ?? []).length ? ` (${(draft.mcps ?? []).length})` : ''}` },
    { key: 'visibility', label: `可见性${(draft.visibility ?? []).length ? ` (${(draft.visibility ?? []).length})` : ''}` },
  ];

  return (
    <div className="flex h-full min-h-0 w-full flex-col gap-2 p-2">
      {missing.length > 0 && (
        <div className="flex shrink-0 justify-end">
          <Popover trigger={missingTrigger(missing.length)} align="right">
            <div className="w-80 p-3">
              <p className="mb-2 text-xs text-slate-400 dark:text-slate-500">
                agent 点名调用、但库里不存在的技能 —— 这是该补哪些技能的依据。
              </p>
              <div className="space-y-1">
                {missing.map((m) => (
                  <div key={m.skill} className="flex items-center gap-2 text-sm">
                    <code className="min-w-0 flex-1 truncate font-mono text-xs" title={m.skill}>
                      {m.skill}
                    </code>
                    <span className="shrink-0 text-xs tabular-nums text-slate-400 dark:text-slate-500">{m.calls} 次</span>
                    <span className="shrink-0 text-xs text-slate-400 dark:text-slate-500">{formatShort(m.lastUsed)}</span>
                  </div>
                ))}
              </div>
            </div>
          </Popover>
        </div>
      )}

      {error && <p className="text-sm text-red-600 dark:text-red-400">{error}</p>}

      {/* 按渗透阶段分类:同一技能可在多个阶段出现;全部=不过滤 */}
      <div className="flex shrink-0 flex-wrap items-center gap-1.5">
        {PHASE_FILTERS.map((p) => {
          const active = phaseFilter === p.key;
          const count = filterSkillsByPhase(items, p.key).length;
          return (
            <button
              key={p.key || 'all'}
              type="button"
              onClick={() => setPhaseFilter(p.key)}
              className={`rounded-full border px-2.5 py-1 text-xs transition-colors ${
                active
                  ? 'border-emerald-500 bg-emerald-50 text-emerald-700 dark:border-emerald-600 dark:bg-emerald-900/30 dark:text-emerald-300'
                  : 'border-slate-300 text-slate-600 hover:bg-slate-100 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800'
              }`}
            >
              {p.label}
              <span className="ml-1 tabular-nums text-slate-400 dark:text-slate-500">{count}</span>
            </button>
          );
        })}
      </div>

      <div className="flex min-h-0 flex-1 overflow-hidden">
        {/* 左栏:操作 + 目录树 */}
        <div className="flex w-64 shrink-0 flex-col overflow-y-auto rounded-xl border border-slate-200 dark:border-slate-800">
          <div className="flex flex-col gap-2 border-b border-slate-200 p-2 dark:border-slate-800">
            <button
              type="button"
              onClick={() => setCreateOpen(true)}
              className="flex w-full items-center justify-center gap-1.5 rounded-md border border-slate-300 px-2.5 py-1.5 text-sm text-slate-600 hover:bg-slate-100 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800"
            >
              <Plus className="h-3.5 w-3.5" />
              新建技能
            </button>
            <button
              type="button"
              onClick={() => uploadRef.current?.click()}
              disabled={uploading}
              title="上传 zip 压缩包(需包含 SKILL.md),服务端解压安装"
              className="flex w-full items-center justify-center gap-1.5 rounded-md border border-slate-300 px-2.5 py-1.5 text-sm text-slate-600 hover:bg-slate-100 disabled:opacity-50 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800"
            >
              <Upload className={`h-3.5 w-3.5 ${uploading ? 'animate-pulse' : ''}`} />
              {uploading ? '安装中…' : '上传 zip 安装'}
            </button>
            <input
              ref={uploadRef}
              type="file"
              accept=".zip,application/zip"
              className="hidden"
              onChange={(e) => handleUploadPick(e.target.files)}
            />
          </div>
          {loading && items.length === 0 ? (
            <p className="p-3 text-xs text-slate-400 dark:text-slate-500">加载中…</p>
          ) : (
            <SkillTree
              skills={shownSkills}
              emptyHint={phaseFilter ? '该阶段暂无技能' : undefined}
              selectedSkill={selectedSkill}
              selectedPath={selectedPath}
              onSelectSkill={(name) => void select(name, null)}
              onSelectFile={(skill, path) => void select(skill, path)}
              onCreate={handleCreateEntry}
              onDeleteSkill={(name) => setPendingDelete({ kind: 'skill', name })}
              onDeletePath={(skill, path) => setPendingDelete({ kind: 'path', skill, path })}
            />
          )}
        </div>

        {/* 右栏:总览 / 技能详情 / 文件编辑 */}
        <div className="min-w-0 flex-1 overflow-y-auto pl-4">
          {!selectedSkill && (
            <SkillsOverview skills={shownSkills} missing={missing} loading={loading} onSelect={(name) => void select(name, null)} />
          )}
          {selectedSkill && selectedPath === null && selectedMeta && (
            <SkillDetail
              meta={selectedMeta}
              mcpNames={mcpNames}
              agents={agents}
              visibility={visibility[selectedMeta.name] ?? []}
              usageCalls={usageCalls}
              usageLoading={usageLoading}
              onToggleMcp={(mcp, on) => {
                void toggleSkillMcp(selectedMeta.name, mcp, on).then((ok) => {
                  if (ok) push(`已${on ? '关联' : '取消关联'}「${mcp}」`, 'success');
                  else toastError('MCP 关联保存失败');
                });
              }}
              onToggleVisibility={(agentId) => {
                void toggleVisibility(selectedMeta.name, agentId).then((ok) => {
                  if (ok) push('可见性已更新', 'success');
                  else toastError('可见性更新失败');
                });
              }}
            />
          )}
          {selectedSkill && selectedPath !== null && <SkillFileEditor />}
        </div>
      </div>

      {/* 新建技能抽屉 */}
      <Drawer open={createOpen} onClose={() => setCreateOpen(false)} title="新建技能" width="34rem">
        <div className="flex flex-col gap-4">
          <Tabs tabs={tabs} active={tab} onChange={setTab} />
          {tab === 'basic' && (
            <div className="flex flex-col gap-3">
              <div className="grid gap-1.5">
                <label className="text-xs text-slate-500 dark:text-slate-400">
                  名称<span className="text-red-500">*</span>(1-64 字符,字母/中文开头,可用连字符)
                </label>
                <input
                  className="input font-mono"
                  placeholder="sqli-deepdive"
                  value={draft.name}
                  onChange={(e) => setDraft({ ...draft, name: e.target.value })}
                />
              </div>
              <div className="grid gap-1.5">
                <label className="text-xs text-slate-500 dark:text-slate-400">
                  描述<span className="text-red-500">*</span>(agent 何时用它)
                </label>
                <textarea
                  className="input resize-none"
                  rows={2}
                  value={draft.description}
                  onChange={(e) => setDraft({ ...draft, description: e.target.value })}
                />
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div className="grid gap-1.5">
                  <label className="text-xs text-slate-500 dark:text-slate-400">license(可选)</label>
                  <input
                    className="input"
                    placeholder="MIT / Proprietary"
                    value={draft.license ?? ''}
                    onChange={(e) => setDraft({ ...draft, license: e.target.value })}
                  />
                </div>
                <div className="grid gap-1.5">
                  <label className="text-xs text-slate-500 dark:text-slate-400">compatibility(可选)</label>
                  <input
                    className="input"
                    placeholder="linux / windows"
                    value={draft.compatibility ?? ''}
                    onChange={(e) => setDraft({ ...draft, compatibility: e.target.value })}
                  />
                </div>
              </div>
              <div className="grid gap-1.5">
                <label className="text-xs text-slate-500 dark:text-slate-400">执行方法(Markdown 正文,可留空由服务端脚手架)</label>
                <textarea
                  className="input min-h-40 resize-none font-mono text-xs leading-relaxed"
                  placeholder={'## 执行方法\n\n1. 先探测错误\n2. 区分盲注类型\n\n脚本放 scripts/ 目录。'}
                  value={draft.instructions ?? ''}
                  onChange={(e) => setDraft({ ...draft, instructions: e.target.value })}
                />
              </div>
            </div>
          )}
          {tab === 'mcp' && (
            <div className="flex flex-col gap-2">
              <p className="text-xs text-slate-400 dark:text-slate-500">技能加载时解锁的 MCP server(延迟接入的工具面)。</p>
              {mcpNames.length === 0 ? (
                <p className="text-xs text-slate-400 dark:text-slate-500">暂无 MCP server。</p>
              ) : (
                mcpNames.map((n) => (
                  <CheckboxRow
                    key={n}
                    label={n}
                    checked={(draft.mcps ?? []).includes(n)}
                    onChange={() => toggleDraftItem('mcps', n)}
                  />
                ))
              )}
            </div>
          )}
          {tab === 'visibility' && (
            <div className="flex flex-col gap-2">
              <p className="text-xs text-slate-400 dark:text-slate-500">
                勾选后创建即对对应 agent 可见(不勾 = 全部不可见,之后可再开)。
              </p>
              {agents.length === 0 ? (
                <p className="text-xs text-slate-400 dark:text-slate-500">暂无 agent。</p>
              ) : (
                agents.map((a) => (
                  <CheckboxRow
                    key={a.id}
                    label={a.name}
                    hint={a.key}
                    checked={(draft.visibility ?? []).includes(a.id)}
                    onChange={() => toggleDraftItem('visibility', a.id)}
                  />
                ))
              )}
            </div>
          )}
          <div className="flex justify-end gap-2 border-t border-slate-200 pt-3 dark:border-slate-800">
            <button
              type="button"
              onClick={() => setCreateOpen(false)}
              className="rounded-md border border-slate-300 px-3 py-1.5 text-sm text-slate-600 hover:bg-slate-100 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800"
            >
              取消
            </button>
            <button
              type="button"
              onClick={handleCreateSkill}
              disabled={creating}
              className="rounded-md bg-emerald-600 px-3 py-1.5 text-sm text-white hover:bg-emerald-500 disabled:opacity-50"
            >
              {creating ? '创建中…' : '创建'}
            </button>
          </div>
        </div>
      </Drawer>

      {/* 删除确认(技能 / 文件 / 目录) */}
      <ConfirmDialog
        open={pendingDelete !== null}
        danger
        title={
          pendingDelete?.kind === 'skill' ? `删除技能「${pendingDelete.name}」` : `删除「${pendingDelete?.path ?? ''}」`
        }
        message={
          pendingDelete?.kind === 'skill'
            ? '技能目录将整体删除(含全部文件与可见性配置),不可恢复。'
            : pendingDelete?.kind === 'path'
              ? '目录/文件删除后不可恢复;删除目录会连带其下全部内容。'
              : ''
        }
        onConfirm={handleDelete}
        onCancel={() => setPendingDelete(null)}
      />

      {/* 覆盖安装确认(zip 上传 409) */}
      <ConfirmDialog
        open={overwriteFile !== null}
        danger
        title="技能已存在"
        message={`「${overwriteFile?.name.replace(/\.zip$/i, '') ?? ''}」已存在。用上传的压缩包覆盖安装吗?原目录内容将被替换。`}
        onConfirm={handleOverwrite}
        onCancel={() => setOverwriteFile(null)}
      />
    </div>
  );
}

/** 缺失清单行的时间列(短格式;空值给 —)。 */
function formatShort(ts?: string): string {
  if (!ts) return '—';
  return formatDate(ts).slice(5, 16); // MM-DD HH:mm
}
