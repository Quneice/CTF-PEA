// stores/useAuthStore.ts — 认证状态机。
// checking → setup(密码未初始化)| login(已初始化无 token)| ready(token 有效)
//          → error(status 查询失败:DB 503/网络)。
// 上游 authStatus 特意把读失败标成 503 而非 initialized:false——把数据库故障
// 伪装成"未初始化"会把用户推向覆盖已有密码的路;error 态是那条注释的镜像。

import { create } from "zustand";
import { ApiError, api, authStatus, getApiToken, initPassword, login as apiLogin, onUnauthorized, setApiToken } from "../lib/api";

export type AuthStatusState = "checking" | "setup" | "login" | "ready" | "error";

const TOKEN_KEY = "ctf_pentest_token";

function loadSavedToken(): string | null {
  try {
    return globalThis.localStorage?.getItem(TOKEN_KEY) ?? null;
  } catch {
    return null;
  }
}

function saveToken(t: string | null): void {
  try {
    if (t) globalThis.localStorage?.setItem(TOKEN_KEY, t);
    else globalThis.localStorage?.removeItem(TOKEN_KEY);
  } catch {
    // 无 localStorage(隐私模式等)→ 仅内存态
  }
}

interface AuthState {
  status: AuthStatusState;
  token: string | null;
  error: string | null;
  /** App 挂载时调用一次:恢复本地 token → 探测后端认证状态。 */
  bootstrap: () => Promise<void>;
  setup: (password: string) => Promise<boolean>;
  login: (username: string, password: string) => Promise<boolean>;
  logout: () => void;
  clearError: () => void;
}

export const useAuthStore = create<AuthState>()((set, get) => {
  // api 层 401(任意业务请求)→ 清凭据回 login。
  onUnauthorized(() => {
    if (get().status === "ready") {
      saveToken(null);
      set({ status: "login", token: null, error: "登录已过期,请重新登录" });
    }
  });

  return {
    status: "checking",
    token: null,
    error: null,

    bootstrap: async () => {
      const saved = loadSavedToken();
      setApiToken(saved);
      set({ token: saved });
      let initialized: boolean;
      try {
        ({ initialized } = await authStatus());
      } catch (e) {
        set({ status: "error", error: e instanceof ApiError ? e.message : "后端不可用" });
        return;
      }
      if (!initialized) {
        // 未初始化过密码 → 本地 token 必然无效,清掉防误导。
        saveToken(null);
        setApiToken(null);
        set({ token: null, status: "setup" });
        return;
      }
      if (!saved) {
        set({ status: "login" });
        return;
      }
      // 有本地 token → 发一个已认证 GET 验真(此时状态机还在 checking,
      // onUnauthorized 的 ready 守卫不会触发,这里显式落 login)。
      try {
        await api("/api/tasks");
        if (get().token === saved) set({ status: "ready" });
      } catch (e) {
        if (e instanceof ApiError && e.status === 401) {
          saveToken(null);
          setApiToken(null);
          set({ status: "login", token: null });
          return;
        }
        // 后端瞬时故障但 token 未被否定 → 仍按已登录放行,业务页自行重试。
        set({ status: "ready" });
      }
    },

    setup: async (password) => {
      set({ error: null });
      try {
        const { token } = await initPassword(password);
        saveToken(token);
        setApiToken(token);
        set({ status: "ready", token });
        return true;
      } catch (e) {
        // 失败落回 setup 页自身状态(而非保留进入前状态),错误交给页面呈现。
        set({ status: "setup", error: e instanceof ApiError ? e.message : "设置失败" });
        return false;
      }
    },

    login: async (username, password) => {
      set({ error: null });
      try {
        const { token } = await apiLogin(username, password);
        saveToken(token);
        setApiToken(token);
        set({ status: "ready", token });
        return true;
      } catch (e) {
        set({ status: "login", error: e instanceof ApiError ? e.message : "登录失败" });
        return false;
      }
    },

    logout: () => {
      saveToken(null);
      setApiToken(null);
      set({ status: "login", token: null });
    },

    clearError: () => set({ error: null }),
  };
});

// 供测试/壳层使用的 re-export(避免测试直接依赖内部导入路径)。
export { getApiToken, setApiToken };
