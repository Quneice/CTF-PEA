import { MonitorDown } from 'lucide-react';
import SettingsCard from './SettingsCard';

// 更新卡 —— 静态说明(非目标裁剪):上游 webui 有在线更新卡(GET /api/update/*),
// 桌面版不支持在线更新,不接任何 update 端点、不发任何请求。
export default function UpdateDisabledCard() {
  return (
    <SettingsCard
      title="软件更新"
      icon={MonitorDown}
      description={
        <>
          桌面版不支持在线更新。请前往项目发布页下载新版本安装包,覆盖安装即可完成升级;配置与数据库不受影响。
        </>
      }
    >
      <div className="rounded-md border border-slate-200 bg-slate-50 px-3 py-2 text-xs text-slate-500 dark:border-slate-800 dark:bg-slate-800/50 dark:text-slate-400">
        当前无可用更新渠道(桌面版离线更新)。
      </div>
    </SettingsCard>
  );
}
