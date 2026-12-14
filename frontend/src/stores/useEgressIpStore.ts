// useEgressIpStore — 当前实际出口 IP（GET /api/egress/ip）。
// 后端按“此刻 agent 真正走的链路”探测：捕获开经 MITM、关经全局代理/直连，
// 3 秒服务端缓存 + 单飞；前端只在顶栏 chip 挂一个轮询实例。
import { create } from 'zustand';
import { api } from '@/lib/api';

export interface EgressIpSnapshot {
  ok: boolean;
  ip: string;
  route: string; // capture_global | capture_direct | global | direct
  routeLabel: string;
  via: string;
  latencyMs: number;
  checkedAt: string;
  error: string;
}

export function mapEgressIp(raw: Record<string, unknown> | null): EgressIpSnapshot {
  return {
    ok: !!raw?.ok,
    ip: typeof raw?.ip === 'string' ? raw.ip : '',
    route: typeof raw?.route === 'string' ? raw.route : 'unknown',
    routeLabel: typeof raw?.route_label === 'string' ? raw.route_label : '',
    via: typeof raw?.via === 'string' ? raw.via : '',
    latencyMs: typeof raw?.latency_ms === 'number' ? raw.latency_ms : 0,
    checkedAt: typeof raw?.checked_at === 'string' ? raw.checked_at : '',
    error: typeof raw?.error === 'string' ? raw.error : '',
  };
}

interface EgressIpState {
  data: EgressIpSnapshot | null;
  loading: boolean;
  error: string | null;
  refresh: () => Promise<void>;
  /** 代理不可用时切到直连（持久化，恢复代理需在代理池重新激活）。 */
  setDirect: () => Promise<void>;
}

export const useEgressIpStore = create<EgressIpState>()((set, get) => ({
  data: null,
  loading: false,
  error: null,

  refresh: async () => {
    set({ loading: true, error: null });
    try {
      const raw = await api<Record<string, unknown>>('/api/egress/ip');
      set({ data: mapEgressIp(raw), loading: false });
    } catch (e) {
      set({ loading: false, error: e instanceof Error ? e.message : '出口探测失败' });
    }
  },

  setDirect: async () => {
    try {
      await api('/api/egress/direct', { method: 'POST', body: '{}' });
      await get().refresh();
    } catch (e) {
      set({ error: e instanceof Error ? e.message : '切换直连失败' });
      throw e;
    }
  },
}));
