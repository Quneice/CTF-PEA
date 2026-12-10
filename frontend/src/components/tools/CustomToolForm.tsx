import { useEffect, useState } from "react";
import { Save, Search, Trash2 } from "lucide-react";
import ConfirmDialog from "@/components/common/ConfirmDialog";
import Drawer from "@/components/common/Drawer";
import Select from "@/components/common/Select";
import Switch from "@/components/common/Switch";
import ToolTestPanel from "@/components/tools/ToolTestPanel";
import type {
  CustomToolDraft,
  ToolInfo,
  ToolKind,
} from "@/stores/useToolsStore";
import { TOOL_KINDS, useToolsStore } from "@/stores/useToolsStore";
import { useToastStore } from "@/stores/useToastStore";

// 自定义工具编辑抽屉(对照 up:…/tools/page.tsx CustomToolDialog):
// - 四类工具:shell(bash 环境声明,无可执行内容)/ command(命令模板 {param})/
//   script(仅 Python;stdin 收参数 JSON + TOOL_* env)/ http(原生请求 + 可设代理)
// - 参数 JSON Schema 文本(http 必须带 properties);绑定 agent;启用/延迟 schema 开关
// - 内嵌测试面板(dry-run 未保存草稿);编辑态可删除(二次确认)
// 保存走 store.saveCustomTool(key=null → POST;否则 PUT)。

interface CustomToolFormProps {
  /** null = 新建;ToolInfo = 编辑既有自定义工具(key 只读) */
  edit: ToolInfo | null;
  open: boolean;
  onClose: () => void;
}

/** exec 表单中间态(timeoutMs 以字符串承载输入框,提交时转数字)。 */
interface ExecFields {
  command: string;
  code: string;
  method: string;
  url: string;
  headers: string;
  body: string;
  timeoutMs: string;
  proxy: string;
  useRecordingProxy: boolean;
}

const EMPTY_EXEC: ExecFields = {
  command: "",
  code: "",
  method: "GET",
  url: "",
  headers: "",
  body: "",
  timeoutMs: "",
  proxy: "",
  useRecordingProxy: false,
};

const KIND_OPTIONS = TOOL_KINDS.map((k) => ({
  value: k,
  label:
    k === "shell"
      ? "shell(bash 环境声明)"
      : k === "command"
        ? "命令(shell 命令模板)"
        : k === "script"
          ? "脚本(Python)"
          : "HTTP 请求",
}));

export default function CustomToolForm({
  edit,
  open,
  onClose,
}: CustomToolFormProps) {
  const isNew = edit === null;
  const [key, setKey] = useState("");
  const [description, setDescription] = useState("");
  const [kind, setKind] = useState<ToolKind>("shell");
  const [ex, setEx] = useState<ExecFields>(EMPTY_EXEC);
  const [schemaText, setSchemaText] = useState("");
  const [bound, setBound] = useState<string[]>([]);
  const [deferred, setDeferred] = useState(false);
  const [enabled, setEnabled] = useState(true);
  const [confirmDelete, setConfirmDelete] = useState(false);

  const agents = useToolsStore((s) => s.agents);
  const saveCustomTool = useToolsStore((s) => s.saveCustomTool);
  const deleteCustomTool = useToolsStore((s) => s.deleteCustomTool);
  const detectPython = useToolsStore((s) => s.detectPython);
  const pythonDetecting = useToolsStore((s) => s.pythonDetecting);
  const pythonInterpreter = useToolsStore((s) => s.pythonInterpreter);
  const push = useToastStore((s) => s.push);

  // 打开/切换目标时重置表单(编辑回填)
  useEffect(() => {
    if (!open) return;
    if (!edit) {
      setKey("");
      setDescription("");
      setKind("shell");
      setEx(EMPTY_EXEC);
      setSchemaText("");
      setBound([]);
      setDeferred(false);
      setEnabled(true);
      return;
    }
    const e = edit.exec ?? {};
    setKey(edit.key);
    setDescription(edit.description);
    setKind(
      (TOOL_KINDS as string[]).includes(edit.kind)
        ? (edit.kind as ToolKind)
        : "shell",
    );
    setEx({
      command: String(e.command ?? ""),
      code: String(e.code ?? ""),
      method: String(e.method ?? "GET"),
      url: String(e.url ?? ""),
      headers: e.headers ? JSON.stringify(e.headers, null, 2) : "",
      body: String(e.body ?? ""),
      timeoutMs: e.timeout_ms ? String(e.timeout_ms) : "",
      proxy: String(e.proxy ?? ""),
      useRecordingProxy: !!e.use_recording_proxy,
    });
    setSchemaText(
      edit.schema && Object.keys(edit.schema as object).length
        ? JSON.stringify(edit.schema, null, 2)
        : "",
    );
    setBound([...edit.agents]);
    setDeferred(edit.deferred);
    setEnabled(edit.enabled);
  }, [open, edit]);

  /** 按 kind 构造 exec 规格(http 的 headers 非法 JSON 在保存/测试前单独校验)。 */
  const buildExec = (): Record<string, unknown> => {
    if (kind === "shell") return {};
    const t = ex.timeoutMs ? Number(ex.timeoutMs) : undefined;
    if (kind === "command") return { command: ex.command, timeout_ms: t };
    if (kind === "script") return { code: ex.code, timeout_ms: t };
    let headers: Record<string, string> = {};
    if (ex.headers.trim()) {
      try {
        headers = JSON.parse(ex.headers) as Record<string, string>;
      } catch {
        headers = {};
      }
    }
    return {
      method: ex.method,
      url: ex.url,
      headers,
      body: ex.body,
      timeout_ms: t,
      proxy: ex.proxy,
      use_recording_proxy: ex.useRecordingProxy,
    };
  };

  const toggleAgent = (k: string) =>
    setBound((b) => (b.includes(k) ? b.filter((x) => x !== k) : [...b, k]));

  /** http 工具的 headers 必须是 JSON 对象(模板占位符在值里)。 */
  const headersInvalid = (): boolean => {
    if (kind !== "http" || !ex.headers.trim()) return false;
    try {
      JSON.parse(ex.headers);
      return false;
    } catch {
      return true;
    }
  };

  const draft = (): CustomToolDraft => ({
    key: key.trim(),
    description,
    kind,
    schemaText,
    agents: bound,
    enabled,
    deferred: kind === "shell" ? false : deferred,
    exec: buildExec(),
  });

  const handleSave = () => {
    if (headersInvalid()) {
      push("请求头不是合法 JSON", "error");
      return;
    }
    void saveCustomTool(isNew ? null : edit!.key, draft()).then((ok) => {
      if (ok) {
        push(isNew ? "自定义工具已创建" : "自定义工具已保存", "success");
        onClose();
      } else {
        push(useToolsStore.getState().error || "保存失败", "error");
      }
    });
  };

  const handleDelete = () => {
    if (!edit) return;
    setConfirmDelete(false);
    void deleteCustomTool(edit.key).then((ok) => {
      if (ok) {
        push("自定义工具已删除", "success");
        onClose();
      } else {
        push(useToolsStore.getState().error || "删除失败", "error");
      }
    });
  };

  const handleDetect = () => {
    void detectPython().then((p) => {
      if (p) push(`检测到 python:${p}`, "success");
      else push(useToolsStore.getState().error || "未检测到 python", "error");
    });
  };

  const execForPanel = { kind, exec: buildExec() };

  return (
    <>
      <Drawer
        open={open}
        onClose={onClose}
        title={isNew ? "新建自定义工具" : `编辑自定义工具:${edit?.key ?? ""}`}
        width="42rem"
      >
        <div className="flex flex-col gap-4">
          <div className="grid gap-1.5">
            <label className="text-xs text-slate-500 dark:text-slate-400">
              Key(唯一标识,agent 调用名)
            </label>
            <input
              className="input font-mono"
              placeholder="crt_sh"
              value={key}
              disabled={!isNew}
              onChange={(e) => setKey(e.target.value)}
            />
          </div>

          <div className="grid gap-1.5">
            <label className="text-xs text-slate-500 dark:text-slate-400">
              描述(agent 选择工具时看到的说明)
            </label>
            <textarea
              className="input resize-none"
              rows={2}
              value={description}
              onChange={(e) => setDescription(e.target.value)}
            />
          </div>

          <div className="grid gap-1.5">
            <label className="text-xs text-slate-500 dark:text-slate-400">
              类型
            </label>
            <Select
              value={kind}
              onChange={(v) => setKind(v as ToolKind)}
              options={KIND_OPTIONS}
            />
            {kind === "shell" && (
              <p className="text-xs text-slate-400 dark:text-slate-500">
                shell 类型是 bash 环境声明,没有可执行内容;它只把环境信息带进
                Bash 工具的描述。
              </p>
            )}
          </div>

          {kind === "command" && (
            <div className="grid gap-1.5">
              <label className="text-xs text-slate-500 dark:text-slate-400">
                命令模板(参数以 {"{param}"} 占位,按 schema 渲染后执行,如 nmap -p{" "}
                {"{ports}"} {"{target}"})
              </label>
              <textarea
                className="input resize-none font-mono text-xs"
                rows={2}
                value={ex.command}
                onChange={(e) => setEx({ ...ex, command: e.target.value })}
              />
            </div>
          )}

          {kind === "script" && (
            <div className="grid gap-1.5">
              <label className="text-xs text-slate-500 dark:text-slate-400">
                Python 代码(参数 JSON 走 stdin,标量参数镜像为 TOOL_* 环境变量)
              </label>
              <textarea
                className="input resize-none font-mono text-xs"
                rows={8}
                placeholder={
                  "import json,sys\nargs=json.load(sys.stdin)\nprint(...)"
                }
                value={ex.code}
                onChange={(e) => setEx({ ...ex, code: e.target.value })}
              />
              <div className="flex items-center gap-2 text-xs text-slate-500 dark:text-slate-400">
                <button
                  type="button"
                  onClick={handleDetect}
                  disabled={pythonDetecting}
                  className="flex items-center gap-1 rounded-md border border-slate-300 px-2 py-1 hover:bg-slate-100 disabled:opacity-50 dark:border-slate-700 dark:hover:bg-slate-800"
                >
                  <Search className="h-3 w-3" />
                  {pythonDetecting ? "检测中…" : "检测 python 解释器"}
                </button>
                <span className="truncate font-mono">
                  {pythonInterpreter || "未检测"}
                </span>
              </div>
            </div>
          )}

          {kind === "http" && (
            <div className="grid gap-2">
              <div className="flex gap-2">
                <div className="grid w-24 shrink-0 gap-1.5">
                  <label className="text-xs text-slate-500 dark:text-slate-400">
                    Method
                  </label>
                  <input
                    className="input font-mono text-xs"
                    value={ex.method}
                    onChange={(e) => setEx({ ...ex, method: e.target.value })}
                  />
                </div>
                <div className="grid min-w-0 flex-1 gap-1.5">
                  <label className="text-xs text-slate-500 dark:text-slate-400">
                    URL({"{param}"} 占位)
                  </label>
                  <input
                    className="input font-mono text-xs"
                    value={ex.url}
                    onChange={(e) => setEx({ ...ex, url: e.target.value })}
                  />
                </div>
              </div>
              <div className="grid gap-1.5">
                <label className="text-xs text-slate-500 dark:text-slate-400">
                  请求头(JSON;值可含 {"{param}"} 占位)
                </label>
                <textarea
                  className="input resize-none font-mono text-xs"
                  rows={2}
                  placeholder={'{"Authorization": "Bearer {token}"}'}
                  value={ex.headers}
                  onChange={(e) => setEx({ ...ex, headers: e.target.value })}
                />
              </div>
              <div className="grid gap-1.5">
                <label className="text-xs text-slate-500 dark:text-slate-400">
                  请求体(可含 {"{param}"} 占位)
                </label>
                <textarea
                  className="input resize-none font-mono text-xs"
                  rows={2}
                  value={ex.body}
                  onChange={(e) => setEx({ ...ex, body: e.target.value })}
                />
              </div>
              <div className="flex items-center gap-4">
                <div className="grid flex-1 gap-1.5">
                  <label className="text-xs text-slate-500 dark:text-slate-400">
                    出口代理(空=直连)
                  </label>
                  <input
                    className="input font-mono text-xs"
                    value={ex.proxy}
                    onChange={(e) => setEx({ ...ex, proxy: e.target.value })}
                  />
                </div>
                <label className="mt-4 flex shrink-0 items-center gap-2 text-sm">
                  <Switch
                    checked={ex.useRecordingProxy}
                    onChange={(v) => setEx({ ...ex, useRecordingProxy: v })}
                  />
                  走录制代理
                </label>
              </div>
            </div>
          )}

          {kind !== "shell" && (
            <div className="grid w-40 gap-1.5">
              <label className="text-xs text-slate-500 dark:text-slate-400">
                超时(毫秒;空=默认)
              </label>
              <input
                className="input"
                type="number"
                value={ex.timeoutMs}
                onChange={(e) => setEx({ ...ex, timeoutMs: e.target.value })}
              />
            </div>
          )}

          {kind !== "shell" && (
            <div className="grid gap-1.5">
              <label className="text-xs text-slate-500 dark:text-slate-400">
                参数 JSON Schema(http 工具必填 properties;其余留空为薄壳{" "}
                {"{args}"})
              </label>
              <textarea
                className="input resize-none font-mono text-xs"
                rows={4}
                placeholder={
                  '{"type":"object","properties":{"target":{"type":"string"}},"required":["target"]}'
                }
                value={schemaText}
                onChange={(e) => setSchemaText(e.target.value)}
              />
            </div>
          )}

          <div className="grid gap-1.5">
            <label className="text-xs text-slate-500 dark:text-slate-400">
              绑定 agent(不绑=对全部可见;按 server 装配语义)
            </label>
            <div className="flex flex-wrap gap-3">
              {agents.map((a) => (
                <label key={a.key} className="flex items-center gap-2 text-sm">
                  <input
                    type="checkbox"
                    checked={bound.includes(a.key)}
                    onChange={() => toggleAgent(a.key)}
                    className="h-4 w-4 accent-emerald-600"
                  />
                  {a.name}
                  <span className="font-mono text-xs text-slate-400 dark:text-slate-500">
                    {a.key}
                  </span>
                </label>
              ))}
              {agents.length === 0 && (
                <span className="text-xs text-slate-400 dark:text-slate-500">
                  暂无 agent
                </span>
              )}
            </div>
          </div>

          <div className="flex items-center gap-6">
            <label className="flex items-center gap-2 text-sm">
              <Switch checked={enabled} onChange={setEnabled} /> 启用
            </label>
            {kind !== "shell" && (
              <label className="flex items-center gap-2 text-sm">
                <Switch checked={deferred} onChange={setDeferred} /> 延迟
                schema(走检索式工具发现)
              </label>
            )}
          </div>

          {kind !== "shell" && (
            <ToolTestPanel kind={execForPanel.kind} exec={execForPanel.exec} />
          )}
        </div>

        <div className="mt-4 flex items-center gap-2 border-t border-slate-200 pt-3 dark:border-slate-800">
          <button
            type="button"
            onClick={handleSave}
            className="flex items-center gap-1.5 rounded-md bg-emerald-600 px-3 py-1.5 text-sm text-white hover:bg-emerald-500"
          >
            <Save className="h-3.5 w-3.5" />
            {isNew ? "创建" : "保存"}
          </button>
          {!isNew && (
            <button
              type="button"
              onClick={() => setConfirmDelete(true)}
              className="flex items-center gap-1.5 rounded-md border border-slate-300 px-3 py-1.5 text-sm text-red-600 hover:bg-red-50 dark:border-slate-700 dark:text-red-400 dark:hover:bg-red-950/40"
            >
              <Trash2 className="h-3.5 w-3.5" />
              删除
            </button>
          )}
        </div>
      </Drawer>

      {/* 删除确认:放 Drawer 外层,避免叠层上下文纠缠 */}
      <ConfirmDialog
        open={confirmDelete}
        title="删除自定义工具"
        message={`确定删除自定义工具「${edit?.key ?? ""}」吗?agent 将不再能调用它。`}
        danger
        onConfirm={handleDelete}
        onCancel={() => setConfirmDelete(false)}
      />
    </>
  );
}
