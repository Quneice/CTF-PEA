import { useEffect, useState } from 'react';
import { Bell, Plus, Trash2 } from 'lucide-react';
import ConfirmDialog from '@/components/common/ConfirmDialog';
import Drawer from '@/components/common/Drawer';
import EmptyState from '@/components/common/EmptyState';
import Switch from '@/components/common/Switch';
import Tabs from '@/components/common/Tabs';
import { FilterSummary } from '@/components/notify/ChannelFields';
import ChannelForm from '@/components/notify/ChannelForm';
import DeliveryList from '@/components/notify/DeliveryList';
import { formatDuration } from '@/lib/formatters';
import { KIND_LABEL } from '@/stores/notify/notifyFields';
import type { NotifyChannel } from '@/lib/types';
import { useNotifyStore } from '@/stores/useNotifyStore';
import { useToastStore } from '@/stores/useToastStore';

// 通知渠道配置页(对照 up:web/src/app/(main)/system/notify/page.tsx,610 行 + _components/,
// 语义对照不抄代码;组件拆分:ChannelFields=单字段控件,ChannelForm=抽屉表单,DeliveryList=投递记录):
// - 顶部:标题 + 推送总开关(PUT /api/settings 的 notify_enabled)
// - 健康度磁贴:渠道(启用/总数)/ 今日已发 / 待发 / 失败 / 最老积压(meta.stats)
// - 全局设置卡:回链地址(notify_public_base_url)+ 汇总周期(notify_digest_interval_min)
// - 页签:渠道(卡片网格:类型/模式徽标 + 过滤摘要 + 开关/删除)/ 投递记录(筛选 + 重发)
// - 渠道抽屉:类型(meta 驱动,编辑态锁定)+ 名称 + 动态字段 + 推送策略 + 过滤规则;编辑可发测试
// 掩码契约:回显凭据是 "__masked__[:…尾6位]",原样回传 = 保留库中原值(见 ChannelFields)。

/** 磁贴(健康度一格)。 */
function StatTile({ label, value, hint, danger }: { label: string; value: string; hint?: string; danger?: boolean }) {
  return (
    <div className="rounded-xl border border-slate-200 p-3 dark:border-slate-800">
      <p className="text-xs text-slate-400 dark:text-slate-500">{label}</p>
      <p className={`text-lg font-semibold tabular-nums ${danger ? 'text-red-600 dark:text-red-400' : 'text-slate-800 dark:text-slate-100'}`}>{value}</p>
      {hint && <p className={`text-xs ${danger ? 'text-red-600 dark:text-red-400' : 'text-slate-400 dark:text-slate-500'}`}>{hint}</p>}
    </div>
  );
}

export default function NotifyPage() {
  const push = useToastStore((s) => s.push);
  const {
    meta,
    channels,
    loading,
    error,
    saving,
    globalSaving,
    draft,
    testingId,
    load,
    openDraft,
    closeDraft,
    setDraft,
    setDraftConfig,
    setDraftKind,
    secretKeysFor,
    saveDraft,
    testChannel,
    deleteChannel,
    toggleChannelEnabled,
    saveGlobals,
  } = useNotifyStore();

  const [tab, setTab] = useState('channels');
  const [baseURL, setBaseURL] = useState('');
  const [digestMin, setDigestMin] = useState('');
  const [pendingDelete, setPendingDelete] = useState<NotifyChannel | null>(null);

  useEffect(() => {
    void load().then(() => {
      const m = useNotifyStore.getState().meta;
      if (m) {
        setBaseURL(m.publicBaseUrl);
        setDigestMin(m.digestIntervalMin > 0 ? String(m.digestIntervalMin) : '');
      }
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const toastError = (fallback: string) => push(useNotifyStore.getState().error || fallback, 'error');

  const handleSaveDraft = () => {
    void saveDraft().then((ok) => {
      if (ok) push('渠道已保存', 'success');
      else toastError('渠道保存失败');
    });
  };

  const handleTest = (id: number) => {
    void testChannel(id).then((ms) => {
      if (ms != null) push(`测试消息已发送(${ms} ms)`, 'success');
      else push(useNotifyStore.getState().error || '测试发送失败', 'error');
    });
  };

  const handleDelete = () => {
    const ch = pendingDelete;
    setPendingDelete(null);
    if (!ch) return;
    void deleteChannel(ch.id).then((ok) => {
      if (ok) push(`已删除渠道:${ch.name}`, 'success');
      else toastError('渠道删除失败');
    });
  };

  const handleToggleEnabled = (ch: NotifyChannel) => {
    void toggleChannelEnabled(ch).then((ok) => {
      if (ok) push(`已${ch.enabled ? '停用' : '启用'}:${ch.name}`, 'success');
      else toastError('开关更新失败');
    });
  };

  const handleToggleGlobal = (on: boolean) => {
    void saveGlobals({ enabled: on }).then((ok) => {
      if (ok) push(on ? '推送已开启' : '推送已暂停', 'success');
      else toastError('全局设置保存失败');
    });
  };

  const handleSaveGlobal = () => {
    const n = Number(digestMin);
    void saveGlobals({
      publicBaseUrl: baseURL,
      ...(digestMin.trim() !== '' && Number.isFinite(n) && n > 0 ? { digestMin: n } : {}),
    }).then((ok) => {
      if (ok) push('全局设置已保存', 'success');
      else toastError('全局设置保存失败');
    });
  };

  const editingChannel = draft != null && draft.id != null;
  const editingId = editingChannel ? draft!.id! : 0;
  const currentKind = draft?.kind ?? '';
  const kindMeta = meta?.kinds.find((k) => k.kind === currentKind);

  return (
    <div className="mx-auto flex w-full max-w-7xl flex-col gap-4 p-4 sm:p-6">
      {/* 头部:标题 + 推送总开关 */}
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-base font-semibold text-slate-800 dark:text-slate-100">通知</h1>
          <p className="text-xs text-slate-400 dark:text-slate-500">漏洞事件推送到 IM / Webhook / 邮箱;渠道各自带过滤与限流</p>
        </div>
        {meta && (
          <div className="flex shrink-0 items-center gap-2 text-sm text-slate-600 dark:text-slate-300">
            <span>推送总开关</span>
            <Switch checked={meta.enabled} disabled={globalSaving} onChange={handleToggleGlobal} />
          </div>
        )}
      </div>

      {error && <p className="text-sm text-red-600 dark:text-red-400">{error}</p>}

      {/* 健康度磁贴 */}
      {meta && (
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-5">
          <StatTile label="渠道" value={`${meta.stats.channelsOn} / ${meta.stats.channels}`} hint="启用 / 总数" />
          <StatTile label="今日已发" value={String(meta.stats.sentToday)} />
          <StatTile label="待发" value={String(meta.stats.pending)} />
          <StatTile label="失败" value={String(meta.stats.failed)} danger={meta.stats.failed > 0} />
          <StatTile
            label="最老积压"
            value={meta.stats.backlogAgeMs > 0 ? formatDuration(meta.stats.backlogAgeMs) : '—'}
            hint={meta.stats.backlogAgeMs > 5 * 60_000 ? '投递可能卡住了' : undefined}
            danger={meta.stats.backlogAgeMs > 5 * 60_000}
          />
        </div>
      )}

      {/* 全局设置 */}
      {meta && (
        <div className="rounded-xl border border-slate-200 p-4 dark:border-slate-800">
          <h2 className="mb-3 text-sm font-semibold text-slate-700 dark:text-slate-200">全局设置</h2>
          <div className="grid gap-3 sm:grid-cols-2">
            <div className="grid gap-1.5">
              <label className="text-xs text-slate-500 dark:text-slate-400">外部访问地址(推送回链)</label>
              <input className="input" placeholder="https://ctf-pentest.example.com" value={baseURL} onChange={(e) => setBaseURL(e.target.value)} />
              <p className="text-xs text-slate-400 dark:text-slate-500">推送消息里「查看详情」链接的来源;留空则不带回链。</p>
            </div>
            <div className="grid gap-1.5">
              <label className="text-xs text-slate-500 dark:text-slate-400">汇总周期(分钟)</label>
              <input className="input" type="number" min={1} max={1440} placeholder="30" value={digestMin} onChange={(e) => setDigestMin(e.target.value)} />
              <p className="text-xs text-slate-400 dark:text-slate-500">汇总模式下多条漏洞合并推送的周期;默认 {meta.defaultDigestMin || 30} 分钟。</p>
            </div>
          </div>
          <div className="mt-3">
            <button
              type="button"
              onClick={handleSaveGlobal}
              disabled={globalSaving}
              className="rounded-md bg-emerald-600 px-3 py-1.5 text-sm text-white hover:bg-emerald-500 disabled:opacity-50"
            >
              {globalSaving ? '保存中…' : '保存全局设置'}
            </button>
          </div>
        </div>
      )}

      {/* 页签:渠道 / 投递记录 */}
      <Tabs
        tabs={[
          { key: 'channels', label: `渠道(${channels.length})` },
          { key: 'deliveries', label: '投递记录' },
        ]}
        active={tab}
        onChange={setTab}
      />

      {tab === 'channels' &&
        (loading && channels.length === 0 ? (
          <p className="text-sm text-slate-400 dark:text-slate-500">加载中…</p>
        ) : channels.length === 0 ? (
          <EmptyState
            icon={Bell}
            title="暂无通知渠道"
            hint="接入钉钉 / 飞书 / 企微 / Webhook / Telegram / SMTP,发现高危漏洞即时推送。"
            action={
              <button type="button" onClick={() => openDraft(null)} className="rounded-md bg-emerald-600 px-3 py-1.5 text-sm text-white hover:bg-emerald-500">
                添加渠道
              </button>
            }
          />
        ) : (
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
            <button
              type="button"
              onClick={() => openDraft(null)}
              className="flex min-h-32 flex-col items-center justify-center gap-2 rounded-xl border border-dashed border-slate-300 text-slate-500 transition hover:bg-slate-50 dark:border-slate-700 dark:text-slate-400 dark:hover:bg-slate-800/50"
            >
              <Plus className="h-6 w-6" />
              <span className="text-sm">添加渠道</span>
            </button>

            {channels.map((ch) => (
              <div
                key={ch.id}
                role="button"
                tabIndex={0}
                onClick={() => openDraft(ch)}
                onKeyDown={(e) => e.key === 'Enter' && openDraft(ch)}
                className="flex cursor-pointer flex-col gap-3 rounded-xl border border-slate-200 p-4 transition hover:border-emerald-500/60 hover:shadow-sm dark:border-slate-800"
              >
                <div className="flex items-center gap-2">
                  <Bell className="h-4 w-4 shrink-0 text-slate-400 dark:text-slate-500" />
                  <h2 className="min-w-0 flex-1 truncate text-sm font-semibold text-slate-800 dark:text-slate-100" title={ch.name}>
                    {ch.name}
                  </h2>
                  {/* 开关/删除在可点卡片上:各自吞掉冒泡,避免顺带打开编辑 */}
                  <div className="flex shrink-0 items-center gap-1.5" onClick={(e) => e.stopPropagation()}>
                    <Switch checked={ch.enabled} onChange={() => handleToggleEnabled(ch)} />
                    <button
                      type="button"
                      aria-label={`删除 ${ch.name}`}
                      onClick={() => setPendingDelete(ch)}
                      className="rounded-md border border-slate-200 p-1 text-slate-400 hover:bg-slate-100 hover:text-red-500 dark:border-slate-800 dark:hover:bg-slate-800"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  </div>
                </div>
                <div className="flex flex-wrap items-center gap-1.5">
                  <span className="rounded border border-slate-200 px-1.5 py-0.5 text-xs text-slate-500 dark:border-slate-700 dark:text-slate-400">
                    {KIND_LABEL[ch.kind] ?? ch.kind}
                  </span>
                  <span className="rounded border border-slate-200 px-1.5 py-0.5 text-xs text-slate-500 dark:border-slate-700 dark:text-slate-400">
                    {ch.mode === 'digest' ? '汇总' : '实时'}
                  </span>
                  {!ch.enabled && (
                    <span className="rounded border border-slate-200 px-1.5 py-0.5 text-xs text-slate-400 dark:border-slate-700 dark:text-slate-500">已停用</span>
                  )}
                </div>
                <FilterSummary filter={ch.filter} />
              </div>
            ))}
          </div>
        ))}

      {tab === 'deliveries' && <DeliveryList />}

      {/* 渠道编辑抽屉 */}
      <Drawer
        open={draft !== null}
        onClose={closeDraft}
        title={editingChannel ? `编辑渠道:${draft!.name}` : '添加通知渠道'}
        width="34rem"
      >
        {draft && (
          <div className="flex flex-col gap-3">
            {editingChannel && (
              <p className="rounded-md bg-slate-50 px-2.5 py-1.5 text-xs text-slate-400 dark:bg-slate-800/60 dark:text-slate-500">
                凭据字段已掩码;留空 = 保留原值,填新值 = 覆盖。「发送测试」用的是当前已保存的配置。
              </p>
            )}
            <ChannelForm
              draft={draft}
              kinds={meta?.kinds ?? []}
              secretKeys={secretKeysFor(currentKind)}
              defaultRate={kindMeta?.defaultRatePerMin ?? 0}
              saving={saving}
              testing={testingId === editingId}
              editing={editingChannel}
              onPatch={setDraft}
              onConfig={setDraftConfig}
              onKind={setDraftKind}
              onSave={handleSaveDraft}
              onTest={() => handleTest(editingId)}
            />
          </div>
        )}
      </Drawer>

      {/* 删除确认 */}
      <ConfirmDialog
        open={pendingDelete !== null}
        danger
        title={`删除渠道「${pendingDelete?.name ?? ''}」`}
        message="删除后不再向该渠道推送;投递历史保留,不可恢复。"
        onConfirm={handleDelete}
        onCancel={() => setPendingDelete(null)}
      />
    </div>
  );
}
