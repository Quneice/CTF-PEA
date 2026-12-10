import { useState } from 'react';
import DebouncedSearch from '@/components/common/DebouncedSearch';
import Drawer from '@/components/common/Drawer';
import Select from '@/components/common/Select';
import { WEEKDAY_LABELS } from '@/lib/scheduleDisplay';
import type { ScheduleDraft } from '@/stores/useSchedulesStore';

// 新建/编辑计划任务表单(计划页抽屉承载)。
// 字段以 server scheduleRequest 为准(server/schedules.go):名称/规则(once 指定日期 |
// weekly 按周)/时区(北京|系统)/起止日期/星期/起止时间/创建后立即启动/绑定任务;
// 无 cron 字段。窗口语义:结束时间为空=持续运行;结束时间早于开始时间=跨午夜窗口。

interface TaskOption {
  id: number;
  name: string;
  status: string;
}

interface ScheduleFormPanelProps {
  draft: ScheduleDraft;
  /** 编辑(true)/新建(false),仅影响标题 */
  editing: boolean;
  tasks: TaskOption[];
  saving: boolean;
  onCancel: () => void;
  onSave: (draft: ScheduleDraft) => void;
}

export default function ScheduleFormPanel({ draft, editing, tasks, saving, onCancel, onSave }: ScheduleFormPanelProps) {
  const [value, setValue] = useState<ScheduleDraft>(draft);
  const [taskQuery, setTaskQuery] = useState('');
  const set = (patch: Partial<ScheduleDraft>) => setValue((v) => ({ ...v, ...patch }));

  const toggleDay = (day: number) =>
    set({
      weekdays: value.weekdays.includes(day)
        ? value.weekdays.filter((x) => x !== day)
        : [...value.weekdays, day].sort((a, b) => a - b),
    });
  const toggleTask = (id: number, on: boolean) =>
    set({
      taskIds: on
        ? value.taskIds.includes(id)
          ? value.taskIds
          : [...value.taskIds, id]
        : value.taskIds.filter((x) => x !== id),
    });

  const q = taskQuery.trim().toLowerCase();
  const filteredTasks = q
    ? tasks.filter((t) => [String(t.id), t.name].some((v) => v.toLowerCase().includes(q)))
    : tasks;

  return (
    <Drawer open onClose={onCancel} title={editing ? '编辑计划' : '新建计划'} width="32rem">
      <div className="flex flex-col gap-4">
        <div className="flex flex-col gap-1.5">
          <label className="text-xs font-medium text-slate-500 dark:text-slate-400">计划名称</label>
          <input
            type="text"
            className="input"
            value={value.name}
            placeholder="例如:周末持续扫描"
            onChange={(e) => set({ name: e.target.value })}
          />
        </div>

        <div className="grid grid-cols-2 gap-3">
          <div className="flex flex-col gap-1.5">
            <label className="text-xs font-medium text-slate-500 dark:text-slate-400">规则</label>
            <Select
              value={value.scheduleType}
              onChange={(v) => set({ scheduleType: v === 'once' ? 'once' : 'weekly' })}
              options={[
                { value: 'weekly', label: '按周' },
                { value: 'once', label: '指定日期' },
              ]}
            />
          </div>
          <div className="flex flex-col gap-1.5">
            <label className="text-xs font-medium text-slate-500 dark:text-slate-400">时区</label>
            <Select
              value={value.timezoneMode}
              onChange={(v) => set({ timezoneMode: v === 'system' ? 'system' : 'beijing' })}
              options={[
                { value: 'beijing', label: '中国北京时间' },
                { value: 'system', label: '系统当前时区' },
              ]}
            />
          </div>
        </div>

        {value.scheduleType === 'once' ? (
          <div className="grid grid-cols-2 gap-3">
            <div className="flex flex-col gap-1.5">
              <label className="text-xs font-medium text-slate-500 dark:text-slate-400">开始日期</label>
              <input type="date" className="input" value={value.runDate} onChange={(e) => set({ runDate: e.target.value })} />
            </div>
            <div className="flex flex-col gap-1.5">
              <label className="text-xs font-medium text-slate-500 dark:text-slate-400">截止日期(可选)</label>
              <input type="date" className="input" value={value.endDate} onChange={(e) => set({ endDate: e.target.value })} />
            </div>
          </div>
        ) : (
          <div className="flex flex-col gap-1.5">
            <label className="text-xs font-medium text-slate-500 dark:text-slate-400">星期</label>
            <div className="flex flex-wrap gap-3">
              {WEEKDAY_LABELS.map((label, index) => (
                <label key={label} className="flex items-center gap-1.5 text-sm">
                  <input
                    type="checkbox"
                    checked={value.weekdays.includes(index + 1)}
                    onChange={() => toggleDay(index + 1)}
                    aria-label={`选择${label}`}
                  />
                  {label}
                </label>
              ))}
            </div>
          </div>
        )}

        <div className="grid grid-cols-2 gap-3">
          <div className="flex flex-col gap-1.5">
            <label className="text-xs font-medium text-slate-500 dark:text-slate-400">开始时间</label>
            <input type="time" className="input" value={value.startTime} onChange={(e) => set({ startTime: e.target.value })} />
          </div>
          <div className="flex flex-col gap-1.5">
            <label className="text-xs font-medium text-slate-500 dark:text-slate-400">结束时间(可选)</label>
            <input type="time" className="input" value={value.endTime} onChange={(e) => set({ endTime: e.target.value })} />
          </div>
        </div>
        <p className="text-xs text-slate-400 dark:text-slate-500">
          结束时间为空表示持续运行;结束时间早于开始时间表示跨午夜窗口。计划窗口结束时任务会暂停,下一次有效窗口自动继续。
        </p>

        <label className="flex items-center gap-2 text-sm">
          <input
            type="checkbox"
            checked={value.startImmediately}
            onChange={(e) => set({ startImmediately: e.target.checked })}
            aria-label="创建后立即启动"
          />
          创建后立即启动,不等待第一个窗口
        </label>

        <div className="flex flex-col gap-1.5">
          <div className="flex items-center justify-between">
            <label className="text-xs font-medium text-slate-500 dark:text-slate-400">绑定任务</label>
            <span className="text-xs text-slate-400 dark:text-slate-500">已选 {value.taskIds.length} 个</span>
          </div>
          <DebouncedSearch value={taskQuery} onChange={setTaskQuery} onSearch={setTaskQuery} placeholder="检索任务名称或 ID…" />
          <div className="max-h-40 overflow-auto rounded-md border border-slate-200 p-2 dark:border-slate-800">
            {tasks.length === 0 ? (
              <p className="py-2 text-sm text-slate-400 dark:text-slate-500">暂无任务</p>
            ) : filteredTasks.length === 0 ? (
              <p className="py-2 text-sm text-slate-400 dark:text-slate-500">没有匹配的任务</p>
            ) : (
              filteredTasks.map((t) => (
                <label key={t.id} className="flex items-center gap-2 py-1 text-sm">
                  <input
                    type="checkbox"
                    checked={value.taskIds.includes(t.id)}
                    onChange={(e) => toggleTask(t.id, e.target.checked)}
                    aria-label={`绑定任务 ${t.name}`}
                  />
                  <span className="truncate">
                    #{t.id} {t.name}
                  </span>
                </label>
              ))
            )}
          </div>
        </div>

        <div className="flex justify-end gap-2">
          <button
            type="button"
            onClick={onCancel}
            className="rounded-md border border-slate-300 px-3 py-1.5 text-sm text-slate-600 hover:bg-slate-100 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800"
          >
            取消
          </button>
          <button
            type="button"
            disabled={saving}
            onClick={() => onSave(value)}
            className="rounded-md bg-emerald-600 px-3 py-1.5 text-sm text-white hover:bg-emerald-500 disabled:cursor-not-allowed disabled:opacity-50"
          >
            {saving ? '保存中…' : '保存计划'}
          </button>
        </div>
      </div>
    </Drawer>
  );
}
