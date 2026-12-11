import { useEffect, useState } from 'react';
import { Save, Server } from 'lucide-react';
import { getPublicServerSettings, savePublicServerSettings } from '@/lib/api';
import { useToastStore } from '@/stores/useToastStore';

// 公网服务器配置:FRP / JNDI(反弹 shell)/ 后续回连类工具默认使用它。
// 只回显 ssh_password_set;密码输入留空 = 保持不变,显式「清除密码」才清空。
export default function PublicServerCard() {
  const push = useToastStore((s) => s.push);
  const [host, setHost] = useState('');
  const [port, setPort] = useState('22');
  const [user, setUser] = useState('');
  const [password, setPassword] = useState('');
  const [passwordSet, setPasswordSet] = useState(false);
  const [domain, setDomain] = useState('');
  const [label, setLabel] = useState('');
  const [configured, setConfigured] = useState(false);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);

  const apply = (r: Awaited<ReturnType<typeof getPublicServerSettings>>) => {
    setHost(r.host ?? '');
    setPort(String(r.ssh_port || 22));
    setUser(r.ssh_user ?? '');
    setPassword('');
    setPasswordSet(!!r.ssh_password_set);
    setDomain(r.domain ?? '');
    setLabel(r.label ?? '');
    setConfigured(!!r.configured);
  };

  const load = async () => {
    setLoading(true);
    try {
      apply(await getPublicServerSettings());
    } catch (e) {
      push(e instanceof Error ? e.message : '加载公网服务器配置失败', 'error');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const save = async (passwordValue?: string | null) => {
    setSaving(true);
    try {
      const r = await savePublicServerSettings({
        host: host.trim(),
        ssh_port: Number(port) || 22,
        ssh_user: user.trim(),
        ssh_password: passwordValue !== undefined ? passwordValue : password !== '' ? password : null,
        domain: domain.trim(),
        label: label.trim(),
      });
      apply(r);
      push('公网服务器配置已保存', 'success');
    } catch (e) {
      push(e instanceof Error ? e.message : '保存失败', 'error');
    } finally {
      setSaving(false);
    }
  };

  return (
    <section className="rounded-xl border border-slate-200 p-4 dark:border-slate-800" aria-label="公网服务器">
      <div className="mb-3 flex items-center justify-between">
        <h2 className="flex items-center gap-2 text-sm font-semibold text-slate-700 dark:text-slate-200">
          <Server className="size-4 text-violet-600 dark:text-violet-400" />
          公网服务器
        </h2>
        <span
          className={`rounded px-1.5 py-0.5 text-[10px] ${
            configured
              ? 'bg-emerald-100 text-emerald-700 dark:bg-emerald-900/60 dark:text-emerald-300'
              : 'bg-slate-100 text-slate-500 dark:bg-slate-800 dark:text-slate-400'
          }`}
        >
          {configured ? '已配置' : '未配置'}
        </span>
      </div>
      <p className="mb-3 text-xs text-slate-400 dark:text-slate-500">
        FRP、JNDI（反弹 shell）等需要公网回连的功能，会默认使用这台服务器的 SSH 凭据与地址；工具参数留空时自动回填，显式填写则以工具参数为准。
      </p>
      {loading ? (
        <p className="text-sm text-slate-400">加载中…</p>
      ) : (
        <div className="space-y-3">
          <div className="grid gap-3 md:grid-cols-2">
            <label className="block text-xs">
              <span className="text-slate-500 dark:text-slate-400">服务器地址 / 公网 IP</span>
              <input
                className="input mt-0.5 font-mono"
                placeholder="1.2.3.4 或 server.example.com"
                value={host}
                onChange={(e) => setHost(e.target.value)}
              />
            </label>
            <label className="block text-xs">
              <span className="text-slate-500 dark:text-slate-400">SSH 端口</span>
              <input
                className="input mt-0.5 font-mono"
                type="number"
                min={1}
                max={65535}
                value={port}
                onChange={(e) => setPort(e.target.value)}
              />
            </label>
            <label className="block text-xs">
              <span className="text-slate-500 dark:text-slate-400">SSH 用户</span>
              <input className="input mt-0.5 font-mono" placeholder="root / ubuntu" value={user} onChange={(e) => setUser(e.target.value)} />
            </label>
            <label className="block text-xs">
              <span className="text-slate-500 dark:text-slate-400">SSH 密码</span>
              <input
                className="input mt-0.5 font-mono"
                type="password"
                autoComplete="new-password"
                placeholder={passwordSet ? '已保存（留空保持不变）' : 'SSH 密码'}
                value={password}
                onChange={(e) => setPassword(e.target.value)}
              />
            </label>
            <label className="block text-xs">
              <span className="text-slate-500 dark:text-slate-400">FRP 自定义域名（可选）</span>
              <input
                className="input mt-0.5 font-mono"
                placeholder="frp.example.com"
                value={domain}
                onChange={(e) => setDomain(e.target.value)}
              />
            </label>
            <label className="block text-xs">
              <span className="text-slate-500 dark:text-slate-400">备注（可选）</span>
              <input className="input mt-0.5" placeholder="生产跳板 / 香港节点" value={label} onChange={(e) => setLabel(e.target.value)} />
            </label>
          </div>
          <div className="flex flex-wrap items-center justify-end gap-2 border-t border-slate-200 pt-3 dark:border-slate-800">
            {passwordSet && (
              <button
                type="button"
                disabled={saving}
                className="rounded-md border border-slate-300 px-3 py-1.5 text-xs text-slate-600 hover:bg-slate-100 disabled:opacity-50 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800"
                onClick={() => void save('')}
              >
                清除已保存密码
              </button>
            )}
            <button
              type="button"
              className="inline-flex items-center gap-1 rounded-md bg-emerald-600 px-3 py-1.5 text-sm text-white hover:bg-emerald-500 disabled:opacity-50"
              disabled={saving}
              onClick={() => void save()}
            >
              <Save className="h-3.5 w-3.5" />
              {saving ? '保存中…' : '保存'}
            </button>
          </div>
        </div>
      )}
    </section>
  );
}
