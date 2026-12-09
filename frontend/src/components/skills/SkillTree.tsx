import { useRef, useState } from 'react';
import { ChevronRight, FileText, FilePlus, Folder, FolderOpen, FolderPlus, Trash2 } from 'lucide-react';
import type { SkillMeta } from '@/lib/types';
import { buildTree, type TreeNode } from '@/stores/useSkillsStore';

// 技能目录树(对照 up:web/src/app/(main)/system/skills/page.tsx 左栏):
// - 技能根节点(点击展开/选中概览)+ 调用次数徽标 + 悬停操作(新建文件/新建目录/删除技能)
// - 子级递归文件树(目录在前;目录悬停可新建/删除,文件悬停可删除/点击编辑)
// - 行内新建输入(Enter 提交 / Escape 取消 / 失焦提交)
// 内联创建状态与展开集合都收在组件内,页面只接回调。

interface SkillTreeProps {
  skills: SkillMeta[];
  /** 列表为空时的提示(阶段过滤后无匹配时使用)。 */
  emptyHint?: string;
  selectedSkill: string | null;
  selectedPath: string | null;
  onSelectSkill: (name: string) => void;
  onSelectFile: (skill: string, path: string) => void;
  /** 新建条目(path 为组件拼好的完整相对路径) */
  onCreate: (skill: string, path: string, kind: 'file' | 'dir') => void;
  onDeleteSkill: (name: string) => void;
  onDeletePath: (skill: string, path: string) => void;
}

interface Creating {
  skill: string;
  inDir: string;
  kind: 'file' | 'dir';
}

/** 展开集合键:技能根为技能名,子目录为 `${skill}:${dirPath}`。 */
function dirKey(skill: string, dirPath: string): string {
  return `${skill}:${dirPath}`;
}

export default function SkillTree({
  skills,
  emptyHint,
  selectedSkill,
  selectedPath,
  onSelectSkill,
  onSelectFile,
  onCreate,
  onDeleteSkill,
  onDeletePath,
}: SkillTreeProps) {
  const [expanded, setExpanded] = useState<Set<string>>(new Set());
  const [creating, setCreating] = useState<Creating | null>(null);
  const [newName, setNewName] = useState('');
  const inputRef = useRef<HTMLInputElement>(null);
  const cancelRef = useRef(false);

  const toggleExpand = (key: string) => {
    setExpanded((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  };

  const startCreate = (skill: string, inDir: string, kind: 'file' | 'dir') => {
    cancelRef.current = false;
    // 展开目标目录链,保证输入框可见
    setExpanded((prev) => {
      const next = new Set(prev);
      next.add(skill);
      let cur = '';
      for (const part of inDir.split('/')) {
        if (!part) continue;
        cur = cur ? `${cur}/${part}` : part;
        next.add(dirKey(skill, cur));
      }
      return next;
    });
    setCreating({ skill, inDir, kind });
    setNewName('');
    setTimeout(() => inputRef.current?.focus(), 20);
  };

  const commitCreate = () => {
    if (cancelRef.current) {
      cancelRef.current = false;
      setCreating(null);
      setNewName('');
      return;
    }
    const c = creating;
    const name = newName.trim();
    setCreating(null);
    setNewName('');
    if (!c || !name) return;
    onCreate(c.skill, c.inDir ? `${c.inDir}/${name}` : name, c.kind);
  };

  /** 行内新建输入(普通函数返回 JSX,避免重挂载丢焦点)。 */
  const inlineInput = (indent: number, key: string) => (
    <div key={key} className="flex items-center gap-1 py-0.5 pr-2" style={{ paddingLeft: indent }}>
      {creating?.kind === 'dir' ? (
        <Folder className="h-3.5 w-3.5 shrink-0 text-amber-500" />
      ) : (
        <FileText className="h-3.5 w-3.5 shrink-0 text-slate-400 dark:text-slate-500" />
      )}
      <input
        ref={inputRef}
        className="input h-6 px-1 py-0 font-mono text-xs"
        placeholder={creating?.kind === 'dir' ? '目录名' : '文件名.py'}
        value={newName}
        onChange={(e) => setNewName(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter') {
            cancelRef.current = false;
            commitCreate();
          }
          if (e.key === 'Escape') {
            cancelRef.current = true;
            setCreating(null);
            setNewName('');
          }
        }}
        onBlur={() => commitCreate()}
      />
    </div>
  );

  /** 递归文件树(缩进 8px 起步,每层 +14px)。 */
  const renderNodes = (nodes: TreeNode[], skill: string, depth: number) => {
    const baseIndent = 8 + (depth + 1) * 14;
    return nodes.map((node) => {
      if (node.type === 'dir') {
        const key = dirKey(skill, node.path);
        const open = expanded.has(key);
        return (
          <div key={`${skill}:${node.path}`}>
            <div
              className="group relative flex cursor-pointer select-none items-center gap-1 rounded py-0.5 pr-1 text-sm hover:bg-slate-100 dark:hover:bg-slate-800"
              style={{ paddingLeft: baseIndent }}
              onClick={() => toggleExpand(key)}
            >
              <ChevronRight
                className={`h-3.5 w-3.5 shrink-0 text-slate-400 transition-transform dark:text-slate-500 ${
                  open ? 'rotate-90' : ''
                }`}
              />
              {open ? (
                <FolderOpen className="h-3.5 w-3.5 shrink-0 text-amber-500" />
              ) : (
                <Folder className="h-3.5 w-3.5 shrink-0 text-amber-500" />
              )}
              <span className="min-w-0 flex-1 truncate" title={node.path}>
                {node.name}
              </span>
              <span className="absolute inset-y-0 right-1 hidden items-center gap-0.5 rounded bg-slate-100 pl-1 group-hover:flex dark:bg-slate-800">
                <IconBtn title="新建文件" onClick={() => startCreate(skill, node.path, 'file')}>
                  <FilePlus className="h-3 w-3" />
                </IconBtn>
                <IconBtn title="新建目录" onClick={() => startCreate(skill, node.path, 'dir')}>
                  <FolderPlus className="h-3 w-3" />
                </IconBtn>
                <IconBtn title="删除目录" danger onClick={() => onDeletePath(skill, node.path)}>
                  <Trash2 className="h-3 w-3" />
                </IconBtn>
              </span>
            </div>
            {open && (
              <>
                {renderNodes(node.children, skill, depth + 1)}
                {creating?.skill === skill && creating.inDir === node.path
                  ? inlineInput(baseIndent + 14, `${skill}:${node.path}:__create__`)
                  : null}
              </>
            )}
          </div>
        );
      }
      const selected = selectedSkill === skill && selectedPath === node.path;
      return (
        <div
          key={`${skill}:${node.path}`}
          className={`group relative flex cursor-pointer select-none items-center gap-1 rounded py-0.5 pr-1 text-sm ${
            selected ? 'bg-emerald-50 text-emerald-700 dark:bg-emerald-900/30 dark:text-emerald-300' : 'hover:bg-slate-100 dark:hover:bg-slate-800'
          }`}
          style={{ paddingLeft: baseIndent + 16 }}
          onClick={() => onSelectFile(skill, node.path)}
        >
          <FileText className="h-3.5 w-3.5 shrink-0 text-slate-400 dark:text-slate-500" />
          <span className="min-w-0 flex-1 truncate font-mono text-xs" title={node.path}>
            {node.name}
          </span>
          <span
            className={`absolute inset-y-0 right-1 hidden items-center rounded pl-1 group-hover:flex ${
              selected ? 'bg-emerald-50 dark:bg-emerald-900/30' : 'bg-slate-100 dark:bg-slate-800'
            }`}
          >
            <IconBtn title="删除文件" danger onClick={() => onDeletePath(skill, node.path)}>
              <Trash2 className="h-3 w-3" />
            </IconBtn>
          </span>
        </div>
      );
    });
  };

  return (
    <div className="p-1">
      {skills.map((s) => {
        const open = expanded.has(s.name);
        const isSkillSelected = selectedSkill === s.name && selectedPath === null;
        return (
          <div key={s.name}>
            <div
              className={`group relative flex cursor-pointer select-none items-center gap-1 rounded px-2 py-1 text-sm ${
                isSkillSelected
                  ? 'bg-emerald-50 text-emerald-700 dark:bg-emerald-900/30 dark:text-emerald-300'
                  : 'hover:bg-slate-100 dark:hover:bg-slate-800'
              }`}
              onClick={() => {
                toggleExpand(s.name);
                onSelectSkill(s.name);
              }}
            >
              <ChevronRight
                className={`h-3.5 w-3.5 shrink-0 text-slate-400 transition-transform dark:text-slate-500 ${
                  open ? 'rotate-90' : ''
                }`}
              />
              {open ? (
                <FolderOpen className="h-3.5 w-3.5 shrink-0 text-sky-500" />
              ) : (
                <Folder className="h-3.5 w-3.5 shrink-0 text-sky-500" />
              )}
              <span className="min-w-0 flex-1 truncate font-semibold" title={s.name}>
                {s.name}
              </span>
              {s.calls > 0 && (
                <span
                  className="shrink-0 rounded bg-slate-100 px-1 text-[10px] tabular-nums text-slate-500 dark:bg-slate-800 dark:text-slate-400"
                  title={`调用 ${s.calls} 次${s.lastUsed ? `,最近 ${s.lastUsed}` : ''}`}
                >
                  {s.calls}
                </span>
              )}
              <span
                className={`absolute inset-y-0 right-1 hidden items-center gap-0.5 rounded pl-1 group-hover:flex ${
                  isSkillSelected ? 'bg-emerald-50 dark:bg-emerald-900/30' : 'bg-slate-100 dark:bg-slate-800'
                }`}
              >
                <IconBtn title="新建文件" onClick={() => startCreate(s.name, '', 'file')}>
                  <FilePlus className="h-3 w-3" />
                </IconBtn>
                <IconBtn title="新建目录" onClick={() => startCreate(s.name, '', 'dir')}>
                  <FolderPlus className="h-3 w-3" />
                </IconBtn>
                <IconBtn title="删除技能" danger onClick={() => onDeleteSkill(s.name)}>
                  <Trash2 className="h-3 w-3" />
                </IconBtn>
              </span>
            </div>
            {open && (
              <>
                {renderNodes(buildTree(s.files), s.name, 0)}
                {creating?.skill === s.name && creating.inDir === '' ? inlineInput(22, `${s.name}:__create__`) : null}
              </>
            )}
          </div>
        );
      })}
      {skills.length === 0 && (
        <p className="p-3 text-xs text-slate-400 dark:text-slate-500">{emptyHint ?? '暂无技能;可新建或上传 zip 安装。'}</p>
      )}
    </div>
  );
}

/** 树行悬停小按钮(阻止冒泡,避免触发行点击)。 */
function IconBtn({
  title,
  danger,
  onClick,
  children,
}: {
  title: string;
  danger?: boolean;
  onClick: () => void;
  children: React.ReactNode;
}) {
  return (
    <button
      type="button"
      title={title}
      onClick={(e) => {
        e.stopPropagation();
        onClick();
      }}
      className={`rounded p-1 hover:bg-slate-200 dark:hover:bg-slate-700 ${
        danger ? 'text-red-500 dark:text-red-400' : 'text-slate-500 dark:text-slate-400'
      }`}
    >
      {children}
    </button>
  );
}
