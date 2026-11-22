// stores/useInterceptConfigStore.ts — 拦截规则配置域(全局规则 CRUD+toggle / 兜底审批 judge / 工具范围 / 资产级规则)。
// server 契约(逐一 grep 核实:server/server.go:1139-1163 路由注册 + server/intercept.go + server/asset_intercept.go):
// - GET/POST /api/intercept/rules、PUT/DELETE /api/intercept/rules/{id}、POST /api/intercept/rules/{id}/toggle
// - GET/PUT  /api/intercept/judge(prompt GET 返回生效值:未设置时服务端回填内置模板全文 → 保存后必须回读)
// - GET      /api/intercept/judge/usage?days=30(累计 + 近 N 天每日;失败静默,统计不可用不影响配置编辑)
// - GET/PUT  /api/intercept/tool-config(enabled_tools 字符串数组;PUT 空数组也要显式提交 [])
// - GET/POST /api/asset-intercept/rules、PUT/DELETE /api/asset-intercept/rules/{id}、POST …/{id}/toggle
// 资产级规则与全局规则是**两张表两个端点前缀**,store 内两套独立状态互不串扰。
// snake_case → camelCase 一律在本 store(mapXxx 来自 intercept/interceptDomain.ts),组件只消费 camelCase。
// 下拉数据:工具列表复用 useToolsStore(GET /api/tools)、profile 列表与连通测试复用 useLlmSettingsStore
// (GET /api/llm/profiles + POST /api/llm/test,T12 审查确认的 test action)——同一端点只由一个 store 拉取。
import { create } from "zustand";
import { ApiError, api } from "../lib/api";
import {
  assetRuleBody,
  judgeBody,
  mapAssetRule,
  mapJudge,
  mapJudgeUsage,
  mapRule,
  ruleBody,
  validateAssetDraft,
  validateRuleDraft,
  type AssetRule,
  type AssetRuleDraft,
  type InterceptRule,
  type JudgeConfigView,
  type JudgeUsageView,
  type RuleDraft,
} from "./intercept/interceptDomain";

interface InterceptConfigState {
  // ---- 全局拦截规则 ----
  rules: InterceptRule[];
  rulesLoading: boolean;
  rulesError: string | null;
  // ---- LLM 兜底审批(judge) ----
  judge: JudgeConfigView | null;
  judgeLoading: boolean;
  judgeSaving: boolean;
  judgeError: string | null;
  usage: JudgeUsageView | null;
  // ---- 工具拦截范围 ----
  scopeTools: string[];
  scopeLoading: boolean;
  scopeSaving: boolean;
  scopeError: string | null;
  // ---- 资产级拦截规则 ----
  assetRules: AssetRule[];
  assetLoading: boolean;
  assetError: string | null;

  loadRules: () => Promise<void>;
  /** id=null → 新建(POST);否则更新(PUT)。客户端先预校验,成功后重拉。 */
  saveRule: (id: number | null, draft: RuleDraft) => Promise<boolean>;
  deleteRule: (id: number) => Promise<boolean>;
  /** 行内开关:POST 独立 toggle 路由 body {enabled}。 */
  toggleRule: (rule: InterceptRule) => Promise<boolean>;

  loadJudge: () => Promise<void>;
  /** PUT 全量配置;成功后回读(prompt 清空时服务端回填内置模板)。 */
  saveJudge: (cfg: JudgeConfigView) => Promise<boolean>;
  /** 清空提示词保存并回读 → 输入框回填内置模板全文;其余字段按调用方当前(含未保存)配置回传。 */
  restoreJudgePrompt: (cfg: JudgeConfigView) => Promise<boolean>;
  /** 兜底审批用量(失败静默);days 固定 30。 */
  loadJudgeUsage: () => Promise<void>;

  loadScope: () => Promise<void>;
  /** PUT enabled_tools;成功后本地同步免重拉。 */
  saveScope: (tools: string[]) => Promise<boolean>;

  loadAssetRules: () => Promise<void>;
  saveAssetRule: (id: number | null, draft: AssetRuleDraft) => Promise<boolean>;
  deleteAssetRule: (id: number) => Promise<boolean>;
  toggleAssetRule: (rule: AssetRule) => Promise<boolean>;

  reset: () => void;
}

const INITIAL = {
  rules: [] as InterceptRule[],
  rulesLoading: false,
  rulesError: null as string | null,
  judge: null as JudgeConfigView | null,
  judgeLoading: false,
  judgeSaving: false,
  judgeError: null as string | null,
  usage: null as JudgeUsageView | null,
  scopeTools: [] as string[],
  scopeLoading: false,
  scopeSaving: false,
  scopeError: null as string | null,
  assetRules: [] as AssetRule[],
  assetLoading: false,
  assetError: null as string | null,
};

/** 兜底审批用量的近 N 天窗口(server 缺省 30,固定带参数)。 */
const JUDGE_USAGE_DAYS = 30;

export const useInterceptConfigStore = create<InterceptConfigState>()((set, get) => {
  const messageOf = (e: unknown, fallback: string): string => (e instanceof ApiError ? e.message : fallback);
  /** 校验/请求失败:落错误并返回 false(动作类 action 的统一收尾)。 */
  const fail = (key: "rulesError" | "judgeError" | "scopeError" | "assetError", msg: string): false => {
    set({ [key]: msg } as Partial<InterceptConfigState>);
    return false;
  };

  // 过期响应守卫:四个域各一个序号(用量单独 usageSeq,与 judge 配置端点互不干扰),
  // load 起手 ++seq,落地前比对(成功/错误两路);快速连续行内 toggle 的重拉、save/delete
  // 后的重拉同走 loadRules/loadAssetRules 的门,慢的旧响应一律丢弃(Phase 1 useNotifyStore/useToolsStore 同标尺)。
  let listSeq = 0;
  let judgeSeq = 0;
  let usageSeq = 0;
  let scopeSeq = 0;
  let assetSeq = 0;

  return {
    ...INITIAL,

    // ---- 全局拦截规则 ----

    loadRules: async () => {
      const seq = ++listSeq;
      set({ rulesLoading: true, rulesError: null });
      try {
        const r = await api<{ rules?: Parameters<typeof mapRule>[0][] }>("/api/intercept/rules");
        if (seq !== listSeq) return;
        set({ rules: (r.rules ?? []).map(mapRule), rulesLoading: false });
      } catch (e) {
        if (seq !== listSeq) return;
        set({ rulesLoading: false, rulesError: messageOf(e, "拦截规则加载失败"), rules: [] });
      }
    },

    saveRule: async (id, draft) => {
      const invalid = validateRuleDraft(draft);
      if (invalid) return fail("rulesError", invalid);
      set({ rulesError: null });
      try {
        const body = JSON.stringify(ruleBody(draft));
        if (id === null) {
          await api("/api/intercept/rules", { method: "POST", body });
        } else {
          await api(`/api/intercept/rules/${id}`, { method: "PUT", body });
        }
        await get().loadRules();
        return true;
      } catch (e) {
        return fail("rulesError", messageOf(e, "拦截规则保存失败"));
      }
    },

    deleteRule: async (id) => {
      set({ rulesError: null });
      try {
        await api(`/api/intercept/rules/${id}`, { method: "DELETE" });
        await get().loadRules();
        return true;
      } catch (e) {
        return fail("rulesError", messageOf(e, "拦截规则删除失败"));
      }
    },

    toggleRule: async (rule) => {
      const next = !rule.enabled;
      set({ rulesError: null });
      try {
        await api(`/api/intercept/rules/${rule.id}/toggle`, {
          method: "POST",
          body: JSON.stringify({ enabled: next }),
        });
        await get().loadRules();
        return true;
      } catch (e) {
        return fail("rulesError", messageOf(e, "规则开关更新失败"));
      }
    },

    // ---- LLM 兜底审批(judge) ----

    loadJudge: async () => {
      const seq = ++judgeSeq;
      set({ judgeLoading: true, judgeError: null });
      try {
        const r = await api<Parameters<typeof mapJudge>[0]>("/api/intercept/judge");
        if (seq !== judgeSeq) return;
        set({ judge: mapJudge(r), judgeLoading: false });
      } catch (e) {
        if (seq !== judgeSeq) return;
        set({ judgeLoading: false, judgeError: messageOf(e, "兜底审批配置加载失败") });
      }
    },

    saveJudge: async (cfg) => {
      set({ judgeSaving: true, judgeError: null });
      try {
        await api("/api/intercept/judge", { method: "PUT", body: JSON.stringify(judgeBody(cfg)) });
        await get().loadJudge(); // 回读:prompt 清空时取回内置模板全文
        set({ judgeSaving: false });
        return true;
      } catch (e) {
        set({ judgeSaving: false, judgeError: messageOf(e, "兜底审批配置保存失败") });
        return false;
      }
    },

    restoreJudgePrompt: async (cfg) => {
      return get().saveJudge({ ...cfg, prompt: "" });
    },

    loadJudgeUsage: async () => {
      const seq = ++usageSeq;
      try {
        const r = await api<Parameters<typeof mapJudgeUsage>[0]>(`/api/intercept/judge/usage?days=${JUDGE_USAGE_DAYS}`);
        if (seq !== usageSeq) return;
        set({ usage: mapJudgeUsage(r) });
      } catch {
        // 用量统计是附带信息,失败不打断配置编辑(对齐上游:静默忽略);过期响应同样丢弃
      }
    },

    // ---- 工具拦截范围 ----

    loadScope: async () => {
      const seq = ++scopeSeq;
      set({ scopeLoading: true, scopeError: null });
      try {
        const r = await api<{ enabled_tools?: string[] }>("/api/intercept/tool-config");
        if (seq !== scopeSeq) return;
        set({ scopeTools: r.enabled_tools ?? [], scopeLoading: false });
      } catch (e) {
        if (seq !== scopeSeq) return;
        set({ scopeLoading: false, scopeError: messageOf(e, "工具范围加载失败") });
      }
    },

    saveScope: async (tools) => {
      set({ scopeSaving: true, scopeError: null });
      try {
        await api("/api/intercept/tool-config", {
          method: "PUT",
          body: JSON.stringify({ enabled_tools: tools }),
        });
        set({ scopeSaving: false, scopeTools: tools }); // 本地同步,免重拉
        return true;
      } catch (e) {
        set({ scopeSaving: false, scopeError: messageOf(e, "工具范围保存失败") });
        return false;
      }
    },

    // ---- 资产级拦截规则(独立端点前缀,与全局规则互不串扰) ----

    loadAssetRules: async () => {
      const seq = ++assetSeq;
      set({ assetLoading: true, assetError: null });
      try {
        const r = await api<{ rules?: Parameters<typeof mapAssetRule>[0][] }>("/api/asset-intercept/rules");
        if (seq !== assetSeq) return;
        set({ assetRules: (r.rules ?? []).map(mapAssetRule), assetLoading: false });
      } catch (e) {
        if (seq !== assetSeq) return;
        set({ assetLoading: false, assetError: messageOf(e, "资产拦截规则加载失败"), assetRules: [] });
      }
    },

    saveAssetRule: async (id, draft) => {
      const invalid = validateAssetDraft(draft);
      if (invalid) return fail("assetError", invalid);
      set({ assetError: null });
      try {
        const body = JSON.stringify(assetRuleBody(draft));
        if (id === null) {
          await api("/api/asset-intercept/rules", { method: "POST", body });
        } else {
          await api(`/api/asset-intercept/rules/${id}`, { method: "PUT", body });
        }
        await get().loadAssetRules();
        return true;
      } catch (e) {
        return fail("assetError", messageOf(e, "资产拦截规则保存失败"));
      }
    },

    deleteAssetRule: async (id) => {
      set({ assetError: null });
      try {
        await api(`/api/asset-intercept/rules/${id}`, { method: "DELETE" });
        await get().loadAssetRules();
        return true;
      } catch (e) {
        return fail("assetError", messageOf(e, "资产拦截规则删除失败"));
      }
    },

    toggleAssetRule: async (rule) => {
      const next = !rule.enabled;
      set({ assetError: null });
      try {
        await api(`/api/asset-intercept/rules/${rule.id}/toggle`, {
          method: "POST",
          body: JSON.stringify({ enabled: next }),
        });
        await get().loadAssetRules();
        return true;
      } catch (e) {
        return fail("assetError", messageOf(e, "规则开关更新失败"));
      }
    },

    reset: () => {
      // 作废全部在途响应:所有序号前移,慢的旧 load 一律不再落地
      listSeq++;
      judgeSeq++;
      usageSeq++;
      scopeSeq++;
      assetSeq++;
      set({ ...INITIAL });
    },
  };
});
