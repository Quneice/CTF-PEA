// stores/skills/skillsDomain.ts — 技能域模型层(从 useSkillsStore 拆出的纯函数/类型/映射):
// - 目录树构建(buildTree;server files 列表目录带尾 "/")
// - 文件路径 → URL 路径段(fileUrlPath;通配路由 {file...} 服务端解码一次,故逐段编码)
// - 技能名称校验(镜像 server validSkillName)
// - snake_case 原始 payload → camelCase 视图映射
// server 契约(server/server_mgmt.go,已 grep 核实)详见 useSkillsStore.ts 头注释。
import type { SkillMeta } from "../../lib/types";
import { ApiError } from "../../lib/api";

// ---- 目录树 ----

/** 目录树节点;path 相对技能根(目录无尾斜杠)。 */
export interface TreeNode {
  name: string;
  path: string;
  type: "file" | "dir";
  children: TreeNode[];
}

/**
 * server files 列表 → 树:目录项带尾 "/"(显式建节点,空目录可见),
 * 文件项隐式补齐父目录;每层目录在前、按名称排序(大小写不敏感)。
 */
export function buildTree(entries: string[]): TreeNode[] {
  const root: TreeNode[] = [];
  const dirMap = new Map<string, TreeNode>();

  function ensureDirChain(dirPath: string, parentNodes: TreeNode[]): TreeNode[] {
    if (dirMap.has(dirPath)) return dirMap.get(dirPath)!.children;
    let nodes = parentNodes;
    let cur = "";
    for (const part of dirPath.split("/")) {
      cur = cur ? `${cur}/${part}` : part;
      if (!dirMap.has(cur)) {
        const d: TreeNode = { name: part, path: cur, type: "dir", children: [] };
        nodes.push(d);
        dirMap.set(cur, d);
      }
      nodes = dirMap.get(cur)!.children;
    }
    return nodes;
  }

  for (const entry of [...entries].sort()) {
    if (entry.endsWith("/")) {
      ensureDirChain(entry.slice(0, -1), root);
      continue;
    }
    const parts = entry.split("/");
    const parentPath = parts.slice(0, -1).join("/");
    const nodes = parentPath ? ensureDirChain(parentPath, root) : root;
    const fname = parts[parts.length - 1];
    if (fname) nodes.push({ name: fname, path: entry, type: "file", children: [] });
  }
  sortNodes(root);
  return root;
}

/** 目录在前,同名忽略大小写排序;递归子层。 */
function sortNodes(nodes: TreeNode[]): void {
  nodes.sort((a, b) => {
    if (a.type !== b.type) return a.type === "dir" ? -1 : 1;
    return a.name.localeCompare(b.name, undefined, { sensitivity: "base" });
  });
  for (const n of nodes) if (n.children.length > 0) sortNodes(n.children);
}

/** 按阶段过滤技能;phase="" 返回全部(含未分类)。 */
export function filterSkillsByPhase<T extends { phases?: string[] }>(skills: T[], phase: string): T[] {
  if (!phase) return skills;
  return skills.filter((s) => (s.phases ?? []).includes(phase));
}

// ---- 文件路径 URL 编码 ----

/**
 * 文件相对路径 → URL 路径段:逐段 encodeURIComponent 后以 "/" 连接。
 * 服务端路由为 /api/skills/{name}/files/{file...}(通配),Go 只解码一次 ——
 * 整段 encode 会把 "/" 变 %2F,逐段编码后 "/" 保持为路径分隔符,中文/空格安全。
 */
export function fileUrlPath(path: string): string {
  return path
    .split("/")
    .map(encodeURIComponent)
    .join("/");
}

// ---- 技能名称校验(镜像 server validSkillName) ----

/**
 * 1-64 字符;小写 ASCII 字母或非 ASCII 字母(中文可)开头;仅字母/数字/连字符;
 * 不以连字符结尾、不含连续连字符。返回 "" 表示通过,否则为错误文案。
 */
export function validateSkillName(name: string): string {
  const n = name.trim();
  if (!n) return "名称不能为空";
  const rs = [...n];
  if (rs.length > 64) return "名称过长(≤64 字符)";
  const isAsciiLower = (r: string) => r >= "a" && r <= "z";
  const isUnicodeLetter = (r: string) => r.charCodeAt(0) > 127 && /\p{L}/u.test(r);
  const isLetter = (r: string) => isAsciiLower(r) || isUnicodeLetter(r);
  const isDigit = (r: string) => (r >= "0" && r <= "9") || (r.charCodeAt(0) > 127 && /\p{N}/u.test(r));
  if (!isLetter(rs[0]) || rs[rs.length - 1] === "-") {
    return "名称需以字母开头(支持中文),不能以连字符结尾";
  }
  for (const r of rs) {
    if (!(isLetter(r) || isDigit(r) || r === "-")) {
      return "名称仅能包含字母/数字/连字符(不能有空格、点、路径分隔符)";
    }
  }
  if (n.includes("--")) return "名称不能包含连续连字符";
  return "";
}

// ---- 类型(camelCase 视图)----

/** 被点名但不存在的技能(GET /api/skills/missing 的行;想用但没有 —— 该补的清单)。 */
export interface MissingSkillStat {
  skill: string;
  calls: number;
  agents: string[];
  lastUsed?: string;
}

/** 单技能最近一次调用明细(GET /api/skills/{name}/usage 的行)。 */
export interface SkillCall {
  ts: string;
  agentKey: string;
  taskId: number;
  sessionId: string;
  argsLen: number;
}

/** 可见性/MCP 勾选用的 agent 选项(GET /api/agents 行的最小子集)。 */
export interface AgentOption {
  id: string; // 数字串(服务端 idStrings)
  key: string;
  name: string;
}

/** 新建技能表单草稿(visibility 为初始对哪些 agent 可见)。 */
export interface SkillCreateDraft {
  name: string;
  description: string;
  license?: string;
  compatibility?: string;
  mcps?: string[];
  instructions?: string;
  visibility?: string[];
}

/** zip 上传结果;conflict=已存在(409,可带 overwrite 重传)。 */
export type UploadSkillResult =
  | { ok: true; name: string; files: number }
  | { ok: false; conflict: boolean; error: string };

// ---- 原始 payload(snake_case)----

export interface RawSkillNode {
  name?: string;
  description?: string;
  license?: string;
  compatibility?: string;
  mcps?: string[];
  phases?: string[];
  files?: string[];
  calls?: number;
  tasks?: number;
  usage_agents?: string[];
  last_used?: string;
}

export interface RawSkillCall {
  ts?: string;
  agent_key?: string;
  task_id?: number;
  session_id?: string;
  args_len?: number;
}

export interface RawMissing {
  skill?: string;
  calls?: number;
  agents?: string[];
  last_used?: string;
}

export interface RawAgentOption {
  id?: string | number;
  key?: string;
  name?: string;
}

// ---- 映射(DTO → camelCase 视图)----

export function mapSkillCall(c: RawSkillCall): SkillCall {
  return {
    ts: c.ts ?? "",
    agentKey: c.agent_key ?? "",
    taskId: c.task_id ?? 0,
    sessionId: c.session_id ?? "",
    argsLen: c.args_len ?? 0,
  };
}

export function mapMissing(m: RawMissing): MissingSkillStat {
  return {
    skill: m.skill ?? "",
    calls: m.calls ?? 0,
    agents: m.agents ?? [],
    lastUsed: m.last_used,
  };
}

export function mapAgentOption(a: RawAgentOption): AgentOption {
  return { id: String(a.id ?? ""), key: a.key ?? "", name: a.name ?? "" };
}

export function mapSkillMeta(s: RawSkillNode): SkillMeta {
  return {
    name: s.name ?? "",
    description: s.description,
    license: s.license,
    compatibility: s.compatibility,
    mcps: s.mcps ?? [],
    phases: s.phases ?? [],
    files: s.files ?? [],
    calls: s.calls ?? 0,
    tasks: s.tasks ?? 0,
    usageAgents: s.usage_agents ?? [],
    lastUsed: s.last_used,
  };
}

export function errorMessage(e: unknown, fallback: string): string {
  return e instanceof ApiError ? e.message : fallback;
}
