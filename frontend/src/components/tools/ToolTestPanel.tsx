import { useState } from 'react';
import { Play } from 'lucide-react';
import { useToolsStore, type ToolTestResult } from '@/stores/useToolsStore';
import { useToastStore } from '@/stores/useToastStore';

// 自定义工具测试面板(对照 up:…/tools/page.tsx CustomToolDialog 内的测试块):
// - 样例参数(JSON 文本)→ POST /tools/custom/test dry-run 当前表单(未保存也可测)
// - 输出上屏(is_error 红显);失败(网络/契约错误)同样落在输出区
// exec 由表单按当前 kind 构造后传入,组件自身不感知各类型字段。

interface ToolTestPanelProps {
  kind: string;
  exec: Record<string, unknown>;
}

export default function ToolTestPanel({ kind, exec }: ToolTestPanelProps) {
  const [paramsText, setParamsText] = useState('');
  const [result, setResult] = useState<ToolTestResult | null>(null);
  const [running, setRunning] = useState(false);
  const testCustomTool = useToolsStore((s) => s.testCustomTool);
  const push = useToastStore((s) => s.push);

  const run = () => {
    let params: Record<string, unknown> = {};
    if (paramsText.trim()) {
      try {
        params = JSON.parse(paramsText) as Record<string, unknown>;
      } catch {
        push('样例参数不是合法 JSON', 'error');
        return;
      }
    }
    setRunning(true);
    setResult(null);
    void testCustomTool(kind, exec, params).then((r) => {
      setResult(r);
      setRunning(false);
    });
  };

  return (
    <div className="grid gap-1.5 rounded-lg border border-slate-200 p-3 dark:border-slate-800">
      <p className="text-xs font-medium text-slate-600 dark:text-slate-300">测试(不保存直接执行)</p>
      <textarea
        className="input resize-none font-mono text-xs"
        rows={2}
        placeholder='样例参数,如 {"target": "example.com"}'
        value={paramsText}
        onChange={(e) => setParamsText(e.target.value)}
      />
      <div>
        <button
          type="button"
          onClick={run}
          disabled={running}
          className="flex items-center gap-1.5 rounded-md border border-slate-300 px-3 py-1.5 text-sm text-slate-600 hover:bg-slate-100 disabled:opacity-50 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800"
        >
          <Play className="h-3.5 w-3.5" />
          {running ? '执行中…' : '运行测试'}
        </button>
      </div>
      {result && (
        <pre
          className={`max-h-64 overflow-auto whitespace-pre-wrap break-words rounded-md bg-slate-950 p-2 font-mono text-xs leading-5 text-slate-100 ${
            result.isError ? 'text-red-300' : ''
          }`}
        >
          {result.output || '(无输出)'}
        </pre>
      )}
    </div>
  );
}
