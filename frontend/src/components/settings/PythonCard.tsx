import { useEffect, useState } from 'react';
import { TerminalSquare } from 'lucide-react';
import SettingsCard from './SettingsCard';
import { useSystemSettingsStore } from '@/stores/useSystemSettingsStore';
import { useToastStore } from '@/stores/useToastStore';

// Python 解释器卡:自定义脚本工具的 python 路径(留空 = 运行时自动检测)。
// POST /api/settings/python/detect → 200 {python_interpreter} | 404(未检测到,如实报错)。
export default function PythonCard() {
  const push = useToastStore((s) => s.push);
  const settings = useSystemSettingsStore((s) => s.settings);
  const saving = useSystemSettingsStore((s) => s.saving);
  const pythonError = useSystemSettingsStore((s) => s.pythonError);
  const save = useSystemSettingsStore((s) => s.save);
  const detectPython = useSystemSettingsStore((s) => s.detectPython);

  const [path, setPath] = useState('');
  const [detecting, setDetecting] = useState(false);

  useEffect(() => {
    setPath(settings?.pythonInterpreter ?? '');
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [settings?.pythonInterpreter]);

  const handleSave = () => {
    save({ pythonInterpreter: path.trim() })
      .then(() => push('Python 解释器已保存', 'success'))
      .catch(() => push(useSystemSettingsStore.getState().error || '保存失败', 'error'));
  };

  const handleDetect = () => {
    setDetecting(true);
    detectPython()
      .then(() => push(`已检测到:${useSystemSettingsStore.getState().settings?.pythonInterpreter}`, 'success'))
      .catch(() => push(useSystemSettingsStore.getState().pythonError || '未检测到 python', 'error'))
      .finally(() => setDetecting(false));
  };

  return (
    <SettingsCard
      title="Python 解释器"
      icon={TerminalSquare}
      description="自定义脚本工具使用的 python 路径;留空则每次运行时自动检测(python3 / python)。"
    >
      <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
        <input
          className="input font-mono"
          placeholder="/usr/bin/python3"
          value={path}
          disabled={saving}
          onChange={(e) => setPath(e.target.value)}
        />
        <div className="flex shrink-0 gap-2">
          <button
            type="button"
            className="rounded-md border border-slate-300 px-3 py-2 text-sm text-slate-600 hover:bg-slate-100 disabled:cursor-not-allowed disabled:opacity-50 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800"
            disabled={detecting}
            onClick={handleDetect}
          >
            {detecting ? '检测中…' : '自动检测'}
          </button>
          <button
            type="button"
            className="rounded-md bg-emerald-600 px-3 py-2 text-sm text-white hover:bg-emerald-500 disabled:cursor-not-allowed disabled:opacity-50"
            disabled={saving || !settings}
            onClick={handleSave}
          >
            保存
          </button>
        </div>
      </div>
      {pythonError && <p className="text-xs text-red-600 dark:text-red-400">{pythonError}</p>}
    </SettingsCard>
  );
}
