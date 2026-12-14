import { Camera, RefreshCcw } from 'lucide-react';
import SettingsCard, { SwitchRow } from './SettingsCard';
import { useSystemSettingsStore } from '@/stores/useSystemSettingsStore';
import { useToastStore } from '@/stores/useToastStore';
import type { SystemSettings } from '@/lib/types';

// 流量捕获卡:traffic_capture(总开关,切换会重建 agent 使代理/流量工具/提示词生效)、
// agent_traffic_binding、浏览器截图两项、opsec_enabled。均为 PUT /api/settings 的可写键
// (server/server.go putSettings req 指针字段,逐一核实)。
export default function CaptureCard() {
  const push = useToastStore((s) => s.push);
  const settings = useSystemSettingsStore((s) => s.settings);
  const saving = useSystemSettingsStore((s) => s.saving);
  const save = useSystemSettingsStore((s) => s.save);

  const toggle = (patch: Partial<SystemSettings>, okText: string) => {
    save(patch)
      .then(() => push(okText, 'success'))
      .catch(() => push(useSystemSettingsStore.getState().error || '保存失败', 'error'));
  };

  return (
    <SettingsCard
      title="流量捕获"
      icon={Camera}
      description="捕获是本地录制,不改变出口;目标流量出网统一走「出口代理」(代理池/直连)。切换会重建 agent,对之后启动的任务生效。"
    >
      {settings && (
        <>
          <SwitchRow
            label={settings.trafficCapture ? '流量捕获:已开启' : '流量捕获:已关闭'}
            hint="捕获的报文可在「流量」页检索、回放与取证"
            checked={settings.trafficCapture}
            disabled={saving}
            onChange={(v) => toggle({ trafficCapture: v }, v ? '流量捕获已开启' : '流量捕获已关闭')}
          />
          <SwitchRow
            label="Agent 流量经捕获录制"
            hint="开启后 agent 目标流量经过本地捕获代理以便录制;出网仍走统一出口(代理池/直连),捕获关闭时无效果"
            checked={settings.agentTrafficBinding}
            disabled={saving}
            onChange={(v) => toggle({ agentTrafficBinding: v }, v ? '已绑定捕获代理' : '已解绑捕获代理')}
          />
          <div className="border-t border-slate-100 pt-3 dark:border-slate-800">
            <SwitchRow
              label="浏览器截图"
              hint="任务执行过程中对页面操作截图留证"
              checked={!!settings.browserScreenshotEnabled}
              disabled={saving}
              onChange={(v) => toggle({ browserScreenshotEnabled: v }, v ? '浏览器截图已开启' : '浏览器截图已关闭')}
            />
          </div>
          <SwitchRow
            label="截图时间戳水印"
            hint="截图左上角叠加当前时间,便于证据对时"
            checked={!!settings.browserScreenshotTimestampEnabled}
            disabled={saving || !settings.browserScreenshotEnabled}
            onChange={(v) => toggle({ browserScreenshotTimestampEnabled: v }, v ? '截图时间戳已开启' : '截图时间戳已关闭')}
          />
          <div className="border-t border-slate-100 pt-3 dark:border-slate-800">
            <SwitchRow
              label="OPSEC 安全模式"
              hint="对高危命令与越界操作追加一层拦截确认"
              checked={!!settings.opsecEnabled}
              disabled={saving}
              onChange={(v) => toggle({ opsecEnabled: v }, v ? 'OPSEC 已开启' : 'OPSEC 已关闭')}
            />
          </div>
          <p className="flex items-center gap-1 text-xs text-slate-400 dark:text-slate-500">
            <RefreshCcw className="size-3" /> 开关即时保存;捕获相关改动对之后启动的任务生效。
          </p>
        </>
      )}
    </SettingsCard>
  );
}
