// stores/useSkillsStore.ts — 技能文件管理(列表/目录树/文件读写删/新建/zip 上传/调用统计/可见性)。
// 纯函数与映射拆在同目录 skills/skillsDomain.ts(树构建/路径编码/名称校验/DTO 映射)。
// server 契约(逐一 grep 核实:server/server.go 路由注册 + server/server_mgmt.go):
// - GET    /api/skills → {skills:[{name,description?,license?,compatibility?,mcps?,phases?,files,calls,tasks,usage_agents,last_used?}]}
//   files 由 walkSkillFiles 生成:目录带尾 "/"(前端树构建依据)、文件不带
// - GET    /api/skills/missing → {missing:[{skill,calls,agents,last_used}]}(被点名但不存在的技能)
// - GET    /api/skills/{name}/usage?limit=N → {calls:[{ts,agent_key,task_id,session_id,args_len}]}
// - GET    /api/skills/{name}/files → {files:string[]};GET/PUT/DELETE /api/skills/{name}/files/{path...}
//   (通配路由;服务端解码一次 → 前端逐段 encodeURIComponent 后按 "/" 拼,见 fileUrlPath)
//   PUT body {content};DELETE → {deleted}
// - POST   /api/skills body {name,description,license?,compatibility?,mcps?,instructions?} → 201 {name}
// - POST   /api/skills/upload multipart 字段 file(zip;±?overwrite=true)→ 201 {name,files};已存在 409
//   api() 会给非空 body 强设 JSON Content-Type,破坏 multipart 边界 → 裸 fetch(先例 useWorkspaceStore)
// - DELETE /api/skills/{name} → {deleted}(server 同时清可见性行)
// - PUT    /api/skills/{name}/meta body 为指针字段(mcps/description/license/compatibility,传了才改)→ {ok}
// - POST   /api/skills/{name}/dirs body {path} → 201 {dir};PUT 空内容建文件(server 自动补父目录)
// - GET    /api/visibility/skill/{name} → {agents:[id串]}
// - POST   /api/visibility/skill/toggle body {agent_id(json ,string 标签 → 数字串字符串),skill_name,visible} → {ok}
// - 侧列表(best-effort):GET /api/agents、GET /api/mcp(新建技能表单的 MCP/可见性勾选)
import { create } from "zustand";
import { api, apiBase, getApiToken } from "../lib/api";
import type { SkillMeta } from "../lib/types";
import {
  errorMessage,
  fileUrlPath,
  mapAgentOption,
  mapMissing,
  mapSkillCall,
  mapSkillMeta,
  validateSkillName,
  type AgentOption,
  type MissingSkillStat,
  type RawAgentOption,
  type RawMissing,
  type RawSkillCall,
  type RawSkillNode,
  type SkillCall,
  type SkillCreateDraft,
  type UploadSkillResult,
} from "./skills/skillsDomain";

interface SkillsState {
  // 列表域
  items: SkillMeta[];
  loading: boolean;
  error: string | null;
  /** 被点名但不存在的技能(缺口清单) */
  missing: MissingSkillStat[];
  /** agent / MCP 选项(新建技能表单与可见性勾选;best-effort 侧列表) */
  agents: AgentOption[];
  mcpNames: string[];
  /** skill 名 → 可见 agent id 列表 */
  visibility: Record<string, string[]>;

  // 选中域(技能概览 或 文件编辑)
  selectedSkill: string | null;
  /** null = 技能概览(详情面板);字符串 = 打开的文件相对路径 */
  selectedPath: string | null;
  /** 选中技能的最近调用明细 */
  usageCalls: SkillCall[];
  usageLoading: boolean;
  /** 打开文件的 textarea 草稿 */
  fileContent: string;
  fileLoading: boolean;
  dirty: boolean;
  saving: boolean;
  fileError: string | null;

  // 操作域
  uploading: boolean;

  load: () => Promise<void>;
  /** 选中技能(path=null → 概览+调用统计)或文件(读内容) */
  select: (skill: string, path: string | null) => Promise<void>;
  clearSelection: () => void;
  setFileContent: (text: string) => void;
  /** 保存打开中的文件(PUT files/{path}) */
  saveFile: () => Promise<boolean>;
  /** 新建技能(名称/描述服务端必填;随后逐 agent 提交初始可见性) */
  createSkill: (draft: SkillCreateDraft) => Promise<boolean>;
  /** zip 上传(server 解压;409 已存在 → conflict=true 由页面确认后 overwrite 重传) */
  uploadZip: (file: File, overwrite: boolean) => Promise<UploadSkillResult>;
  deleteSkill: (name: string) => Promise<boolean>;
  /** 新建子目录(POST dirs)→ 刷新列表 */
  createDir: (skill: string, path: string) => Promise<boolean>;
  /** 新建空文件(PUT 空内容;server 自动补父目录)→ 选中并刷新 */
  createFile: (skill: string, path: string) => Promise<boolean>;
  /** 删除文件/目录树(DELETE files/{path});删中打开中的文件 → 收起编辑器 */
  deletePath: (skill: string, path: string) => Promise<boolean>;
  /** 增删技能关联的 MCP(PUT meta 的 mcps 指针字段;整组提交) */
  toggleSkillMcp: (skill: string, mcp: string, on: boolean) => Promise<boolean>;
  /** 翻转某 agent 对技能的可见性(POST toggle 后重查回填) */
  toggleVisibility: (skill: string, agentId: string) => Promise<boolean>;
  /** 清空本地状态并作废在途响应 */
  reset: () => void;
}

export const useSkillsStore = create<SkillsState>()((set, get) => {
  // 三条过期响应守卫:列表/调用统计/文件读取各自序号,慢的旧响应一律丢弃
  let listSeq = 0;
  let usageSeq = 0;
  let fileSeq = 0;

  return {
    items: [],
    loading: false,
    error: null,
    missing: [],
    agents: [],
    mcpNames: [],
    visibility: {},
    selectedSkill: null,
    selectedPath: null,
    usageCalls: [],
    usageLoading: false,
    fileContent: "",
    fileLoading: false,
    dirty: false,
    saving: false,
    fileError: null,
    uploading: false,

    load: async () => {
      const request = ++listSeq;
      set({ loading: true, error: null });
      // 侧列表 + 缺口清单:best-effort,失败回落空值(不阻塞主列表)
      void api<{ agents?: RawAgentOption[] }>("/api/agents")
        .then((r) => {
          if (request === listSeq) set({ agents: (r.agents ?? []).map(mapAgentOption) });
        })
        .catch(() => {});
      void api<{ servers?: { name?: string }[] }>("/api/mcp")
        .then((r) => {
          if (request === listSeq) set({ mcpNames: (r.servers ?? []).map((m) => m.name ?? "").filter(Boolean) });
        })
        .catch(() => {});
      void api<{ missing?: RawMissing[] }>("/api/skills/missing")
        .then((r) => {
          if (request === listSeq) set({ missing: (r.missing ?? []).map(mapMissing) });
        })
        .catch(() => {});
      try {
        const r = await api<{ skills?: RawSkillNode[] }>("/api/skills");
        if (request !== listSeq) return;
        const items = (r.skills ?? []).map(mapSkillMeta);
        set({ items, loading: false });
        // 逐技能可见性:best-effort(单个失败不阻塞);await 齐了再返回,状态一次性可用
        await Promise.all(
          items.map((sk) =>
            api<{ agents?: string[] }>(`/api/visibility/skill/${encodeURIComponent(sk.name)}`)
              .then((v) => {
                if (request === listSeq)
                  set((s) => ({ visibility: { ...s.visibility, [sk.name]: v.agents ?? [] } }));
              })
              .catch(() => {}),
          ),
        );
      } catch (e) {
        if (request !== listSeq) return;
        set({ loading: false, error: errorMessage(e, "技能列表加载失败"), items: [] });
      }
    },

    select: async (skill, path) => {
      if (path === null) {
        // 技能概览:清文件域,拉最近调用(统计失败静默,不阻塞概览)
        const request = ++usageSeq;
        fileSeq++; // 作废在途文件读取
        set({
          selectedSkill: skill,
          selectedPath: null,
          fileContent: "",
          fileLoading: false,
          fileError: null,
          dirty: false,
          usageCalls: [],
          usageLoading: true,
        });
        try {
          const r = await api<{ calls?: RawSkillCall[] }>(
            `/api/skills/${encodeURIComponent(skill)}/usage?limit=20`,
          );
          if (request !== usageSeq || get().selectedSkill !== skill) return;
          set({ usageCalls: (r.calls ?? []).map(mapSkillCall), usageLoading: false });
        } catch {
          if (request !== usageSeq) return;
          set({ usageCalls: [], usageLoading: false });
        }
        return;
      }
      // 文件读取(逐段编码,通配路由 {file...})
      const request = ++fileSeq;
      usageSeq++; // 作废在途统计
      set({
        selectedSkill: skill,
        selectedPath: path,
        fileLoading: true,
        fileError: null,
        fileContent: "",
        dirty: false,
        usageCalls: [],
        usageLoading: false,
      });
      try {
        const r = await api<{ content?: string }>(
          `/api/skills/${encodeURIComponent(skill)}/files/${fileUrlPath(path)}`,
        );
        if (request !== fileSeq || get().selectedSkill !== skill || get().selectedPath !== path) return;
        set({ fileContent: r.content ?? "", fileLoading: false, dirty: false });
      } catch (e) {
        if (request !== fileSeq) return;
        set({ fileLoading: false, fileError: errorMessage(e, "文件读取失败"), dirty: false });
      }
    },

    clearSelection: () => {
      usageSeq++;
      fileSeq++;
      set({
        selectedSkill: null,
        selectedPath: null,
        usageCalls: [],
        usageLoading: false,
        fileContent: "",
        fileLoading: false,
        fileError: null,
        dirty: false,
      });
    },

    setFileContent: (text) => set({ fileContent: text, dirty: true }),

    saveFile: async () => {
      const { selectedSkill, selectedPath, fileContent } = get();
      if (!selectedSkill || !selectedPath) return false;
      set({ saving: true, error: null });
      try {
        await api(`/api/skills/${encodeURIComponent(selectedSkill)}/files/${fileUrlPath(selectedPath)}`, {
          method: "PUT",
          body: JSON.stringify({ content: fileContent }),
        });
        set({ saving: false, dirty: false });
        return true;
      } catch (e) {
        set({ saving: false, error: errorMessage(e, "保存失败") });
        return false;
      }
    },

    createSkill: async (draft) => {
      const invalid = validateSkillName(draft.name);
      if (invalid) {
        set({ error: invalid });
        return false;
      }
      if (!draft.description.trim()) {
        set({ error: "描述不能为空(server 必填)" });
        return false;
      }
      set({ error: null });
      try {
        await api<{ name: string }>("/api/skills", {
          method: "POST",
          body: JSON.stringify({
            name: draft.name.trim(),
            description: draft.description.trim(),
            license: draft.license ?? "",
            compatibility: draft.compatibility ?? "",
            mcps: draft.mcps ?? [],
            instructions: draft.instructions ?? "",
          }),
        });
      } catch (e) {
        set({ error: errorMessage(e, "技能创建失败") });
        return false;
      }
      // 初始可见性:逐 agent 提交(best-effort,失败不阻断创建流程)
      const name = draft.name.trim();
      for (const id of draft.visibility ?? []) {
        void api("/api/visibility/skill/toggle", {
          method: "POST",
          body: JSON.stringify({ agent_id: id, skill_name: name, visible: true }),
        }).catch(() => {});
      }
      await get().load();
      return true;
    },

    uploadZip: async (file, overwrite) => {
      set({ uploading: true, error: null });
      try {
        // api() 会强设 JSON Content-Type,破坏 multipart 边界 → 裸 fetch(先例 useWorkspaceStore)
        const fd = new FormData();
        fd.append("file", file);
        const headers: Record<string, string> = {};
        const token = getApiToken();
        if (token) headers.Authorization = `Bearer ${token}`;
        const res = await fetch(`${apiBase()}/api/skills/upload${overwrite ? "?overwrite=true" : ""}`, {
          method: "POST",
          headers,
          body: fd,
        });
        const body = (await res.json().catch(() => null)) as
          | { name?: string; files?: number; error?: string }
          | null;
        if (!res.ok) {
          const msg = body?.error ?? `上传失败(${res.status})`;
          set({ uploading: false, error: msg });
          return { ok: false, conflict: res.status === 409, error: msg };
        }
        await get().load();
        set({ uploading: false });
        return { ok: true, name: body?.name ?? "", files: body?.files ?? 0 };
      } catch (e) {
        const msg = errorMessage(e, "上传失败");
        set({ uploading: false, error: msg });
        return { ok: false, conflict: false, error: msg };
      }
    },

    deleteSkill: async (name) => {
      set({ error: null });
      try {
        await api(`/api/skills/${encodeURIComponent(name)}`, { method: "DELETE" });
        // 删的是当前选中(技能或其中文件)→ 收起面板
        if (get().selectedSkill === name) get().clearSelection();
        await get().load();
        return true;
      } catch (e) {
        set({ error: errorMessage(e, "技能删除失败") });
        return false;
      }
    },

    createDir: async (skill, path) => {
      const p = path.trim();
      if (!p) return false;
      set({ error: null });
      try {
        await api(`/api/skills/${encodeURIComponent(skill)}/dirs`, {
          method: "POST",
          body: JSON.stringify({ path: p }),
        });
        await get().load();
        return true;
      } catch (e) {
        set({ error: errorMessage(e, "目录创建失败") });
        return false;
      }
    },

    createFile: async (skill, path) => {
      const p = path.trim();
      if (!p) return false;
      set({ error: null });
      try {
        await api(`/api/skills/${encodeURIComponent(skill)}/files/${fileUrlPath(p)}`, {
          method: "PUT",
          body: JSON.stringify({ content: "" }),
        });
        // 新文件内容已知为空,直接选中(不再拉一次)
        set({ selectedSkill: skill, selectedPath: p, fileContent: "", fileLoading: false, fileError: null, dirty: false });
        await get().load();
        return true;
      } catch (e) {
        set({ error: errorMessage(e, "文件创建失败") });
        return false;
      }
    },

    deletePath: async (skill, path) => {
      set({ error: null });
      try {
        await api(`/api/skills/${encodeURIComponent(skill)}/files/${fileUrlPath(path)}`, { method: "DELETE" });
        if (get().selectedSkill === skill && get().selectedPath === path) get().clearSelection();
        await get().load();
        return true;
      } catch (e) {
        set({ error: errorMessage(e, "删除失败") });
        return false;
      }
    },

    toggleSkillMcp: async (skill, mcp, on) => {
      const cur = get().items.find((i) => i.name === skill)?.mcps ?? [];
      const next = on ? [...cur, mcp] : cur.filter((n) => n !== mcp);
      set({ error: null });
      try {
        // server 用指针字段:mcps 传了才改 → 恒提交整组数组
        await api(`/api/skills/${encodeURIComponent(skill)}/meta`, {
          method: "PUT",
          body: JSON.stringify({ mcps: next }),
        });
        await get().load();
        return true;
      } catch (e) {
        set({ error: errorMessage(e, "MCP 关联保存失败") });
        return false;
      }
    },

    toggleVisibility: async (skill, agentId) => {
      const on = (get().visibility[skill] ?? []).includes(agentId);
      set({ error: null });
      try {
        // agent_id 是 json ,string 标签 → 必须发数字串字符串
        await api("/api/visibility/skill/toggle", {
          method: "POST",
          body: JSON.stringify({ agent_id: agentId, skill_name: skill, visible: !on }),
        });
        const v = await api<{ agents?: string[] }>(`/api/visibility/skill/${encodeURIComponent(skill)}`);
        set((s) => ({ visibility: { ...s.visibility, [skill]: v.agents ?? [] } }));
        return true;
      } catch (e) {
        set({ error: errorMessage(e, "可见性更新失败") });
        return false;
      }
    },

    reset: () => {
      listSeq++;
      usageSeq++;
      fileSeq++;
      set({
        items: [],
        loading: false,
        error: null,
        missing: [],
        agents: [],
        mcpNames: [],
        visibility: {},
        selectedSkill: null,
        selectedPath: null,
        usageCalls: [],
        usageLoading: false,
        fileContent: "",
        fileLoading: false,
        fileError: null,
        dirty: false,
        saving: false,
        uploading: false,
      });
    },
  };
});

// ---- 公共 API 再导出(组件/测试统一从 useSkillsStore 导入)----
export { buildTree, fileUrlPath, filterSkillsByPhase, validateSkillName } from "./skills/skillsDomain";
export type {
  AgentOption,
  MissingSkillStat,
  SkillCall,
  SkillCreateDraft,
  TreeNode,
  UploadSkillResult,
} from "./skills/skillsDomain";
