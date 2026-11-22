import { useEffect, useState } from 'react';
import { KeyRound, Server, Trash2 } from 'lucide-react';
import ConfirmDialog from '@/components/common/ConfirmDialog';
import Modal from '@/components/common/Modal';
import Switch from '@/components/common/Switch';
import SettingsCard from './SettingsCard';
import { useSystemSettingsStore } from '@/stores/useSystemSettingsStore';
import { useToastStore } from '@/stores/useToastStore';
import type { McpServerTokenView } from '@/stores/systemSettings/systemSettingsDomain';

// MCP 服务端卡(桌面版对外暴露 /mcp,供外部 agent 连接):
// - 开关:PUT /api/mcp-server/settings {enabled}(GET 返回 enabled/path/basic_auth_enabled/
//   allowed_ips/trusted_proxies/client_ip —— client_ip 是「把当前管理员请求解析出的地址」,
//   提示加进白名单)
// - 来源白名单:allowed_ips / trusted_proxies(每行一条,PUT 提交数组)
// - 访问令牌:GET/POST /api/mcp-server/tokens(POST → 201 {token 明文只回一次, item})、
//   POST /{id}/revoke、DELETE /{id};scopes ∈ read | task:create | task:control(db/api_tokens.go)
const SCOPES = [
  { value: 'read', label: 'read(只读)' },
  { value: 'task:create', label: 'task:create(创建任务)' },
  { value: 'task:control', label: 'task:control(控制任务)' },
];

/** 令牌状态文案。 */
function tokenStatus(t: McpServerTokenView): { text: string; tone: string } {
  if (t.revoked) return { text: '已吊销', tone: 'bg-slate-100 text-slate-500 dark:bg-slate-500/15 dark:text-slate-400' };
  if (t.expiresAt && new Date(t.expiresAt).getTime() < Date.now()) {
    return { text: '已过期', tone: 'bg-red-100 text-red-700 dark:bg-red-500/15 dark:text-red-400' };
  }
  return { text: '有效', tone: 'bg-emerald-100 text-emerald-700 dark:bg-emerald-500/15 dark:text-emerald-400' };
}

export default function McpServerCard() {
  const push = useToastStore((s) => s.push);
  const mcpSettings = useSystemSettingsStore((s) => s.mcpSettings);
  const mcpTokens = useSystemSettingsStore((s) => s.mcpTokens);
  const mcpLoading = useSystemSettingsStore((s) => s.mcpLoading);
  const mcpSaving = useSystemSettingsStore((s) => s.mcpSaving);
  const createdToken = useSystemSettingsStore((s) => s.createdToken);
  const loadMcp = useSystemSettingsStore((s) => s.loadMcp);
  const saveMcpSettings = useSystemSettingsStore((s) => s.saveMcpSettings);
  const createMcpToken = useSystemSettingsStore((s) => s.createMcpToken);
  const clearCreatedToken = useSystemSettingsStore((s) => s.clearCreatedToken);
  const revokeMcpToken = useSystemSettingsStore((s) => s.revokeMcpToken);
  const deleteMcpToken = useSystemSettingsStore((s) => s.deleteMcpToken);

  const [allowedIps, setAllowedIps] = useState('');
  const [trustedProxies, setTrustedProxies] = useState('');
  const [createOpen, setCreateOpen] = useState(false);
  const [name, setName] = useState('');
  const [scopes, setScopes] = useState<string[]>(['read']);
  const [expiresDays, setExpiresDays] = useState('30');
  const [pendingDelete, setPendingDelete] = useState<McpServerTokenView | null>(null);
  const [pendingRevoke, setPendingRevoke] = useState<McpServerTokenView | null>(null);

  useEffect(() => {
    void loadMcp();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    setAllowedIps((mcpSettings?.allowedIps ?? []).join('\n'));
    setTrustedProxies((mcpSettings?.trustedProxies ?? []).join('\n'));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mcpSettings?.allowedIps, mcpSettings?.trustedProxies]);

  const linesToList = (text: string) => text.split('\n').map((l) => l.trim()).filter(Boolean);

  const handleSaveAccess = () => {
    saveMcpSettings({ allowedIps: linesToList(allowedIps), trustedProxies: linesToList(trustedProxies) })
      .then(() => push('来源白名单已保存', 'success'))
      .catch(() => push(useSystemSettingsStore.getState().error || '保存失败', 'error'));
  };

  const handleCreate = () => {
    const days = Number(expiresDays);
    if (name.trim() === '') {
      push('请填写令牌名称', 'error');
      return;
    }
    if (!Number.isInteger(days) || days < 0 || days > 3650) {
      push('有效期必须为 0-3650 的整数(0 = 永不过期)', 'error');
      return;
    }
    createMcpToken({ name: name.trim(), scopes, expiresInDays: days })
      .then(() => push('令牌已创建,请立即保存明文', 'success'))
      .catch(() => push(useSystemSettingsStore.getState().error || '创建失败', 'error'));
  };

  const closeCreate = () => {
    setCreateOpen(false);
    setName('');
    setScopes(['read']);
    setExpiresDays('30');
    clearCreatedToken();
  };

  const copyToken = () => {
    const t = useSystemSettingsStore.getState().createdToken;
    if (t) void navigator.clipboard?.writeText(t).then(() => push('已复制到剪贴板', 'success')).catch(() => push('复制失败,请手动选择复制', 'error'));
  };

  return (
    <SettingsCard
      title="MCP 服务端"
      icon={Server}
      description="把桌面版作为一个 MCP 服务器暴露给外部 agent 调用;访问令牌用于外部 agent 的鉴权。"
    >
      {mcpLoading ? (
        <p className="py-4 text-center text-sm text-slate-500 dark:text-slate-400">加载 MCP 服务端配置…</p>
      ) : !mcpSettings ? (
        <p className="py-4 text-center text-sm text-slate-500 dark:text-slate-400">配置不可用(可能未连接数据库)</p>
      ) : (
        <>
          <div className="flex items-center justify-between gap-4">
            <div className="min-w-0">
              <p className="text-sm text-slate-700 dark:text-slate-200">{mcpSettings.enabled ? 'MCP 服务端:已开启' : 'MCP 服务端:已关闭'}</p>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                端点 <code className="font-mono">{mcpSettings.path}</code>
                {mcpSettings.clientIp && (
                  <> · 本机请求来源 <code className="font-mono">{mcpSettings.clientIp}</code>(如需放行请加入白名单)</>
                )}
              </p>
            </div>
            <Switch checked={mcpSettings.enabled} disabled={mcpSaving} onChange={(v) => saveMcpSettings({ enabled: v }).then(() => push(v ? 'MCP 服务端已开启' : 'MCP 服务端已关闭', 'success')).catch(() => push('开关保存失败', 'error'))} />
          </div>

          <div className="grid gap-3 sm:grid-cols-2">
            <div className="grid gap-1.5">
              <label className="text-xs text-slate-500 dark:text-slate-400">来源白名单(每行一个 IP/CIDR)</label>
              <textarea className="input min-h-16 font-mono text-xs" placeholder={'192.168.1.10\n10.0.0.0/24'} value={allowedIps} disabled={mcpSaving} onChange={(e) => setAllowedIps(e.target.value)} />
            </div>
            <div className="grid gap-1.5">
              <label className="text-xs text-slate-500 dark:text-slate-400">可信代理(经反代部署时填写,用于还原真实来源)</label>
              <textarea className="input min-h-16 font-mono text-xs" placeholder="10.0.0.2" value={trustedProxies} disabled={mcpSaving} onChange={(e) => setTrustedProxies(e.target.value)} />
            </div>
          </div>
          <button
            type="button"
            className="self-start rounded-md border border-slate-300 px-3 py-1.5 text-sm text-slate-600 hover:bg-slate-100 disabled:opacity-50 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800"
            disabled={mcpSaving}
            onClick={handleSaveAccess}
          >
            保存白名单
          </button>

          {/* 令牌列表 */}
          <div className="border-t border-slate-100 pt-3 dark:border-slate-800">
            <div className="mb-2 flex items-center justify-between">
              <p className="flex items-center gap-1.5 text-sm font-medium text-slate-700 dark:text-slate-200">
                <KeyRound className="size-3.5 text-slate-400 dark:text-slate-500" /> 访问令牌({mcpTokens.length})
              </p>
              <button
                type="button"
                className="rounded-md bg-emerald-600 px-3 py-1.5 text-sm text-white hover:bg-emerald-500 disabled:opacity-50"
                disabled={mcpSaving}
                onClick={() => setCreateOpen(true)}
              >
                新建令牌
              </button>
            </div>
            {mcpTokens.length === 0 ? (
              <p className="py-3 text-center text-xs text-slate-500 dark:text-slate-400">还没有访问令牌 —— 外部 agent 需要令牌才能连接。</p>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-left text-xs">
                  <thead>
                    <tr className="border-b border-slate-200 text-slate-400 dark:border-slate-800 dark:text-slate-500">
                      <th className="py-1.5 pr-2 font-normal">名称</th>
                      <th className="py-1.5 pr-2 font-normal">前缀</th>
                      <th className="py-1.5 pr-2 font-normal">权限</th>
                      <th className="py-1.5 pr-2 font-normal">过期</th>
                      <th className="py-1.5 pr-2 font-normal">状态</th>
                      <th className="py-1.5 pr-2 font-normal"></th>
                    </tr>
                  </thead>
                  <tbody>
                    {mcpTokens.map((t) => {
                      const st = tokenStatus(t);
                      return (
                        <tr key={t.id} className="border-b border-slate-100 last:border-0 dark:border-slate-800/60">
                          <td className="py-1.5 pr-2 text-slate-700 dark:text-slate-200">{t.name}</td>
                          <td className="py-1.5 pr-2 font-mono text-slate-500 dark:text-slate-400">{t.prefix}…</td>
                          <td className="py-1.5 pr-2 text-slate-500 dark:text-slate-400">{t.scopes.join(', ') || '—'}</td>
                          <td className="py-1.5 pr-2 text-slate-500 dark:text-slate-400">{t.expiresAt ? t.expiresAt.slice(0, 10) : '永不'}</td>
                          <td className="py-1.5 pr-2">
                            <span className={`rounded px-1.5 py-0.5 text-[10px] ${st.tone}`}>{st.text}</span>
                          </td>
                          <td className="py-1.5 pr-2">
                            <span className="flex items-center gap-1.5">
                              {!t.revoked && (
                                <button type="button" className="text-slate-500 hover:text-amber-600 dark:text-slate-400 dark:hover:text-amber-400" onClick={() => setPendingRevoke(t)}>
                                  吊销
                                </button>
                              )}
                              <button type="button" className="text-slate-400 hover:text-red-500 dark:text-slate-500 dark:hover:text-red-400" onClick={() => setPendingDelete(t)} aria-label={`删除 ${t.name}`}>
                                <Trash2 className="size-3.5" />
                              </button>
                            </span>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </div>

          {/* 新建令牌抽屉(Modal) */}
          <Modal open={createOpen} onClose={closeCreate} title="新建访问令牌">
            {createdToken ? (
              <div className="flex flex-col gap-3">
                <p className="text-sm text-amber-600 dark:text-amber-400">令牌明文只显示这一次,请立即保存:</p>
                <div className="break-all rounded-md border border-slate-200 bg-slate-50 p-3 font-mono text-xs dark:border-slate-700 dark:bg-slate-800">{createdToken}</div>
                <div className="flex gap-2">
                  <button type="button" className="rounded-md border border-slate-300 px-3 py-1.5 text-sm text-slate-600 hover:bg-slate-100 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800" onClick={copyToken}>
                    复制
                  </button>
                  <button type="button" className="rounded-md bg-emerald-600 px-3 py-1.5 text-sm text-white hover:bg-emerald-500" onClick={closeCreate}>
                    我已保存
                  </button>
                </div>
              </div>
            ) : (
              <div className="flex flex-col gap-3">
                <div className="grid gap-1.5">
                  <label className="text-xs text-slate-500 dark:text-slate-400">名称</label>
                  <input className="input" placeholder="外部 agent" value={name} onChange={(e) => setName(e.target.value)} />
                </div>
                <div className="grid gap-1.5">
                  <label className="text-xs text-slate-500 dark:text-slate-400">权限范围</label>
                  <div className="flex flex-col gap-1.5">
                    {SCOPES.map((s) => (
                      <label key={s.value} className="flex items-center gap-2 text-sm text-slate-700 dark:text-slate-200">
                        <input
                          type="checkbox"
                          className="accent-emerald-600"
                          checked={scopes.includes(s.value)}
                          onChange={(e) => setScopes((prev) => (e.target.checked ? [...prev, s.value] : prev.filter((x) => x !== s.value)))}
                        />
                        {s.label}
                      </label>
                    ))}
                  </div>
                </div>
                <div className="grid gap-1.5">
                  <label className="text-xs text-slate-500 dark:text-slate-400">有效期(天,0 = 永不过期)</label>
                  <input className="input" type="number" min={0} max={3650} value={expiresDays} onChange={(e) => setExpiresDays(e.target.value)} />
                </div>
                <button type="button" className="self-start rounded-md bg-emerald-600 px-3 py-2 text-sm text-white hover:bg-emerald-500 disabled:opacity-50" disabled={mcpSaving || name.trim() === ''} onClick={handleCreate}>
                  {mcpSaving ? '创建中…' : '创建'}
                </button>
              </div>
            )}
          </Modal>

          <ConfirmDialog
            open={pendingRevoke != null}
            title="吊销令牌"
            message={`确认吊销「${pendingRevoke?.name ?? ''}」?使用它的外部 agent 将立即失去访问权限。`}
            danger
            onConfirm={() => {
              const t = pendingRevoke;
              setPendingRevoke(null);
              if (!t) return;
              revokeMcpToken(t.id)
                .then(() => push(`已吊销:${t.name}`, 'success'))
                .catch(() => push('吊销失败', 'error'));
            }}
            onCancel={() => setPendingRevoke(null)}
          />
          <ConfirmDialog
            open={pendingDelete != null}
            title="删除令牌"
            message={`确认删除「${pendingDelete?.name ?? ''}」?删除后不可恢复。`}
            danger
            onConfirm={() => {
              const t = pendingDelete;
              setPendingDelete(null);
              if (!t) return;
              deleteMcpToken(t.id)
                .then(() => push(`已删除:${t.name}`, 'success'))
                .catch(() => push('删除失败', 'error'));
            }}
            onCancel={() => setPendingDelete(null)}
          />
        </>
      )}
    </SettingsCard>
  );
}
