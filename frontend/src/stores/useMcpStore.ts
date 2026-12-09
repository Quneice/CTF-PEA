// stores/useMcpStore.ts — MCP 服务器管理(列表/保存/删除/启停/工具缓存读取/工具重发现/agent 可见性)。
// 纯函数与映射拆在同目录 mcp/mcpDomain.ts(server 映射/草稿校验/请求体/env 解析)。
// server 契约(逐一 grep 核实:server/server.go 路由注册 + server/server_mgmt.go + db/config.go):
// - GET    /api/mcp → {servers:[db.MCPServer]}(args/env 为 JSON 数组/对象;tools 为缓存工具名列表)
// - POST   /api/mcp body 为 db.MCPServer(id=0 新建;>0 更新)→ {id}
//   (服务端仅「新建且 enabled」时自动做一次工具发现,更新不复 spawn)
// - DELETE /api/mcp/{id} → {deleted:id}
// - GET    /api/mcp/{id}/tools → {tools:[{name,description}]}(mcp_tools_cache 读)
// - POST   /api/mcp/{id}/refresh → {tools:[{name,description}]}(即时重发现;404 不存在/502 发现失败)
// - GET    /api/visibility/mcp/{id} → {agents:[id串]}(对 mcp 资源可见的 agent,T19 同系列)
// - POST   /api/visibility/toggle body {agent_id(string),kind:"mcp",resource_id,visible} → {ok}
//   (server pgToggleVisibility:agent_id 带 ,string 标签 → 必须发数字串字符串)
// - 侧列表(best-effort):GET /api/agents(可见性勾选)
// 传输类型:http = Streamable HTTP(新版),sse = 旧版 SSE(README:URL 填 /sse,请求头
// Authorization=Bearer <token>);两者 env 字段即请求头。
import { create } from "zustand";
import { api } from "../lib/api";
import type { McpServer, McpTool } from "../lib/types";
import {
  draftToBody,
  errorMessage,
  mapAgentOption,
  mapMcpServer,
  mapMcpTool,
  serverToDraft,
  validateDraft,
  type AgentOption,
  type McpFormDraft,
  type RawAgentOption,
  type RawMcpServer,
} from "./mcp/mcpDomain";

interface McpState {
  // 列表域
  items: McpServer[];
  loading: boolean;
  error: string | null;
  /** agent 选项(可见性勾选;best-effort 侧列表) */
  agents: AgentOption[];
  /** server id → 可见 agent id 列表 */
  visibility: Record<number, string[]>;

  // 编辑域(抽屉)
  saving: boolean;
  /** 当前抽屉打开的服务器的工具缓存(GET tools / POST refresh 落地) */
  tools: McpTool[];
  toolsLoading: boolean;
  /** 全部工具目录(GET tools?full=1;手动配置 tool_filter 时用) */
  toolOptions: McpTool[];
  toolOptionsLoading: boolean;
  refreshing: boolean;

  load: () => Promise<void>;
  /** 新建/保存(id=null 新建);校验失败 error 落地返回 false */
  save: (draft: McpFormDraft) => Promise<boolean>;
  /** 删除服务器(DELETE /mcp/{id})→ 重拉;清掉本地可见性与工具缓存 */
  remove: (id: number) => Promise<boolean>;
  /** 行内开关:整单回传仅翻转 enabled */
  toggleEnabled: (server: McpServer) => Promise<boolean>;
  /** 读某服务器缓存工具(GET /mcp/{id}/tools) */
  loadTools: (id: number) => Promise<void>;
  /** 读服务端全部工具目录(GET /mcp/{id}/tools?full=1;忽略 tool_filter) */
  loadToolOptions: (id: number) => Promise<void>;
  /** 重发现工具(POST /mcp/{id}/refresh)→ 工具落地 + 重拉列表 */
  refreshTools: (id: number) => Promise<boolean>;
  /** 翻转某 agent 对服务器的可见性(POST toggle 后重查回填) */
  toggleVisibility: (serverId: number, agentId: string) => Promise<boolean>;
  /** 清空本地状态并作废在途响应 */
  reset: () => void;
}

export const useMcpStore = create<McpState>()((set, get) => {
  // 两条过期响应守卫:列表/工具各自序号,慢的旧响应一律丢弃
  let listSeq = 0;
  let toolsSeq = 0;

  return {
    items: [],
    loading: false,
    error: null,
    agents: [],
    visibility: {},
    saving: false,
    tools: [],
    toolsLoading: false,
    toolOptions: [],
    toolOptionsLoading: false,
    refreshing: false,

    load: async () => {
      const request = ++listSeq;
      set({ loading: true, error: null });
      // agent 侧列表:best-effort,失败回落空值(不阻塞主列表)
      void api<{ agents?: RawAgentOption[] }>("/api/agents")
        .then((r) => {
          if (request === listSeq) set({ agents: (r.agents ?? []).map(mapAgentOption) });
        })
        .catch(() => {});
      try {
        const r = await api<{ servers?: RawMcpServer[] }>("/api/mcp");
        if (request !== listSeq) return;
        const items = (r.servers ?? []).map(mapMcpServer);
        set({ items, loading: false });
        // 逐服务器可见性:best-effort(单个失败不阻塞);await 齐了再返回,状态一次性可用
        await Promise.all(
          items.map((m) =>
            api<{ agents?: string[] }>(`/api/visibility/mcp/${m.id}`)
              .then((v) => {
                if (request === listSeq) set((s) => ({ visibility: { ...s.visibility, [m.id]: v.agents ?? [] } }));
              })
              .catch(() => {}),
          ),
        );
      } catch (e) {
        if (request !== listSeq) return;
        set({ loading: false, error: errorMessage(e, "MCP 列表加载失败"), items: [] });
      }
    },

    save: async (draft) => {
      const invalid = validateDraft(draft);
      if (invalid) {
        set({ error: invalid });
        return false;
      }
      set({ saving: true, error: null });
      try {
        await api<{ id: number }>("/api/mcp", { method: "POST", body: JSON.stringify(draftToBody(draft)) });
        set({ saving: false });
        await get().load();
        return true;
      } catch (e) {
        set({ saving: false, error: errorMessage(e, "MCP 保存失败") });
        return false;
      }
    },

    remove: async (id) => {
      set({ error: null });
      try {
        await api(`/api/mcp/${id}`, { method: "DELETE" });
        toolsSeq++; // 作废在途工具读取
        set((s) => {
          const visibility = { ...s.visibility };
          delete visibility[id];
          return { visibility, tools: [], toolsLoading: false, refreshing: false };
        });
        await get().load();
        return true;
      } catch (e) {
        set({ error: errorMessage(e, "MCP 删除失败") });
        return false;
      }
    },

    toggleEnabled: async (server) => {
      set({ error: null });
      try {
        // Reuse the editor's body builder so camelCase `toolFilter` becomes the
        // server's snake_case `tool_filter` instead of being silently dropped.
        const body = draftToBody({ ...serverToDraft(server), enabled: !server.enabled });
        await api("/api/mcp", { method: "POST", body: JSON.stringify(body) });
        await get().load();
        return true;
      } catch (e) {
        set({ error: errorMessage(e, "开关更新失败") });
        return false;
      }
    },

    loadTools: async (id) => {
      const request = ++toolsSeq;
      set({ toolsLoading: true, tools: [] });
      try {
        const r = await api<{ tools?: { name?: string; description?: string }[] }>(`/api/mcp/${id}/tools`);
        if (request !== toolsSeq) return;
        set({ tools: (r.tools ?? []).map(mapMcpTool), toolsLoading: false });
      } catch {
        if (request !== toolsSeq) return;
        set({ tools: [], toolsLoading: false });
      }
    },

    loadToolOptions: async (id) => {
      set({ toolOptionsLoading: true, toolOptions: [] });
      try {
        const r = await api<{ tools?: { name?: string; description?: string }[] }>(`/api/mcp/${id}/tools?full=1`);
        set({ toolOptions: (r.tools ?? []).map(mapMcpTool), toolOptionsLoading: false });
      } catch {
        set({ toolOptions: [], toolOptionsLoading: false });
      }
    },

    refreshTools: async (id) => {
      set({ refreshing: true, error: null });
      try {
        const r = await api<{ tools?: { name?: string; description?: string }[] }>(`/api/mcp/${id}/refresh`, {
          method: "POST",
        });
        toolsSeq++; // 序号前移:在途的 loadTools 响应一律丢弃
        set({ tools: (r.tools ?? []).map(mapMcpTool), toolsLoading: false, refreshing: false });
        await get().load();
        return true;
      } catch (e) {
        set({ refreshing: false, error: errorMessage(e, "工具发现失败") });
        return false;
      }
    },

    toggleVisibility: async (serverId, agentId) => {
      const on = (get().visibility[serverId] ?? []).includes(agentId);
      set({ error: null });
      try {
        // agent_id 是 json ,string 标签 → 必须发数字串字符串
        await api("/api/visibility/toggle", {
          method: "POST",
          body: JSON.stringify({ agent_id: agentId, kind: "mcp", resource_id: serverId, visible: !on }),
        });
        const v = await api<{ agents?: string[] }>(`/api/visibility/mcp/${serverId}`);
        set((s) => ({ visibility: { ...s.visibility, [serverId]: v.agents ?? [] } }));
        return true;
      } catch (e) {
        set({ error: errorMessage(e, "可见性更新失败") });
        return false;
      }
    },

    reset: () => {
      listSeq++;
      toolsSeq++;
      set({
        items: [],
        loading: false,
        error: null,
        agents: [],
        visibility: {},
        saving: false,
        tools: [],
        toolsLoading: false,
        toolOptions: [],
        toolOptionsLoading: false,
        refreshing: false,
      });
    },
  };
});

// ---- 公共 API 再导出(组件/测试统一从 useMcpStore 导入)----
export { draftToBody, emptyDraft, kvToText, parseArgsText, parseEnvText, serverToDraft, validateDraft } from "./mcp/mcpDomain";
export type { AgentOption, McpFormDraft, McpTransport } from "./mcp/mcpDomain";
