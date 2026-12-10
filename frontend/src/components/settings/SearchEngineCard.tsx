import { useEffect, useMemo, useState } from "react";
import { Globe, Save } from "lucide-react";
import { getSearchEngineSettings, saveSearchEngineSettings, testSearchEngine } from "@/lib/api";
import { useToastStore } from "@/stores/useToastStore";

// 网络空间搜索引擎凭据卡(设计 §11/§15):四平台凭据表单 + 逐平台连通性测试。
// GET 响应的 key 永远脱敏(masked 末 4 位);输入框初值是 masked 值,保存时把
// 「仍是 masked 原值」的字段以 null 提交(= 保留原值),只有用户真正改过的字段
// 才携带新值 —— PUT 契约:省略/null=保留,空串=清除。

interface EngineField {
  name: string; // server 字段名(email/api_key/token/username/key)
  label: string;
  secret: boolean; // secret 字段回显 masked,保存时与 masked 原值比较
}

interface EngineDef {
  key: string;
  label: string;
  fields: EngineField[];
}

const ENGINES: EngineDef[] = [
  { key: "fofa", label: "FOFA", fields: [{ name: "email", label: "Email", secret: false }, { name: "key", label: "Key", secret: true }] },
  { key: "hunter", label: "Hunter 鹰图", fields: [{ name: "username", label: "Username", secret: false }, { name: "api_key", label: "API Key", secret: true }] },
  { key: "quake", label: "360 Quake", fields: [{ name: "token", label: "Token", secret: true }] },
  { key: "shodan", label: "Shodan", fields: [{ name: "api_key", label: "API Key", secret: true }] },
];

type EngineState = Record<string, Record<string, string>>; // engine → field → 当前输入值

function labelOf(engine: EngineDef, f: EngineField): string {
  // 供 getByLabelText:平台前缀 + 字段名(大写化处理 camel 场景)
  return `${engine.label} ${f.label.charAt(0).toUpperCase() + f.label.slice(1)}`;
}

export default function SearchEngineCard() {
  const push = useToastStore((s) => s.push);
  const [state, setState] = useState<EngineState>({});
  const [maskedSnapshot, setMaskedSnapshot] = useState<EngineState>({});
  const [configured, setConfigured] = useState<Record<string, boolean>>({});
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [testing, setTesting] = useState<Record<string, "ok" | "fail" | "busy">>({});
  const [testMsg, setTestMsg] = useState<Record<string, string>>({});

  const load = async () => {
    setLoading(true);
    try {
      const res = await getSearchEngineSettings();
      const next: EngineState = {};
      const masked: EngineState = {};
      const conf: Record<string, boolean> = {};
      for (const def of ENGINES) {
        const raw = res[def.key] ?? {};
        next[def.key] = {};
        masked[def.key] = {};
        for (const f of def.fields) {
          const value = f.secret ? String(raw[`${f.name}_masked`] ?? "") : String(raw[f.name] ?? "");
          next[def.key][f.name] = value;
          masked[def.key][f.name] = f.secret ? String(raw[`${f.name}_masked`] ?? "") : value;
        }
        conf[def.key] = Boolean(raw.configured);
      }
      setState(next);
      setMaskedSnapshot(masked);
      setConfigured(conf);
    } catch (e) {
      push(e instanceof Error ? e.message : "加载搜索引擎配置失败", "error");
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const dirty = useMemo(() => {
    return ENGINES.some((def) => def.fields.some((f) => (state[def.key]?.[f.name] ?? "") !== (maskedSnapshot[def.key]?.[f.name] ?? "")));
  }, [state, maskedSnapshot]);

  const handleSave = async () => {
    setSaving(true);
    try {
      const body: Record<string, Record<string, unknown>> = {};
      for (const def of ENGINES) {
        const entry: Record<string, unknown> = {};
        for (const f of def.fields) {
          const current = state[def.key]?.[f.name] ?? "";
          const original = maskedSnapshot[def.key]?.[f.name] ?? "";
          entry[f.name] = current === original ? null : current; // 未改 = null(保留)
        }
        body[def.key] = entry;
      }
      await saveSearchEngineSettings(body);
      push("搜索引擎凭据已保存", "success");
      await load();
    } catch (e) {
      push(e instanceof Error ? e.message : "保存失败", "error");
    } finally {
      setSaving(false);
    }
  };

  const handleTest = async (engineKey: string, label: string) => {
    setTesting((t) => ({ ...t, [engineKey]: "busy" }));
    setTestMsg((m) => ({ ...m, [engineKey]: "" }));
    try {
      const res = await testSearchEngine(engineKey);
      if (res.ok) {
        setTesting((t) => ({ ...t, [engineKey]: "ok" }));
        setTestMsg((m) => ({ ...m, [engineKey]: `连通,命中 ${res.total ?? 0} 条` }));
      } else {
        setTesting((t) => ({ ...t, [engineKey]: "fail" }));
        setTestMsg((m) => ({ ...m, [engineKey]: res.error ?? "连接失败" }));
      }
    } catch (e) {
      setTesting((t) => ({ ...t, [engineKey]: "fail" }));
      setTestMsg((m) => ({ ...m, [engineKey]: e instanceof Error ? e.message : "测试失败" }));
    }
    void label;
  };

  return (
    <section className="rounded-xl border border-slate-200 p-4 dark:border-slate-800" aria-label="网络空间搜索引擎">
      <div className="mb-3 flex items-center justify-between">
        <h2 className="flex items-center gap-2 text-sm font-semibold text-slate-700 dark:text-slate-200">
          <Globe className="size-4 text-sky-600 dark:text-sky-400" />
          网络空间搜索引擎
        </h2>
        <button
          type="button"
          className="inline-flex items-center gap-1 rounded-md bg-emerald-600 px-3 py-1.5 text-sm text-white hover:bg-emerald-500 disabled:opacity-50"
          disabled={saving || !dirty}
          onClick={() => void handleSave()}
        >
          <Save className="h-3.5 w-3.5" />
          保存
        </button>
      </div>
      <p className="mb-3 text-xs text-slate-400 dark:text-slate-500">
        凭据只保存在本地;资产库「导入资产」抽屉与连通性测试使用。保存时未修改的字段保持原值。
      </p>
      {loading ? (
        <p className="text-sm text-slate-400">加载中…</p>
      ) : (
        <div className="grid gap-3 md:grid-cols-2">
          {ENGINES.map((def) => (
            <div key={def.key} className="rounded-lg border border-slate-200 p-3 dark:border-slate-800">
              <div className="mb-2 flex items-center justify-between">
                <span className="text-sm font-medium text-slate-700 dark:text-slate-200">{def.label}</span>
                <span className={`rounded px-1.5 py-0.5 text-[10px] ${configured[def.key] ? "bg-emerald-100 text-emerald-700 dark:bg-emerald-900/60 dark:text-emerald-300" : "bg-slate-100 text-slate-500 dark:bg-slate-800 dark:text-slate-400"}`}>
                  {configured[def.key] ? "已配置" : "未配置"}
                </span>
              </div>
              <div className="space-y-2">
                {def.fields.map((f) => (
                  <label key={f.name} className="block text-xs">
                    <span className="text-slate-400 dark:text-slate-500">{f.label}</span>
                    <input
                      aria-label={labelOf(def, f)}
                      type="text"
                      autoComplete="off"
                      className="mt-0.5 w-full rounded-md border border-slate-300 px-2 py-1 font-mono dark:border-slate-700 dark:bg-slate-900"
                      value={state[def.key]?.[f.name] ?? ""}
                      onChange={(e) =>
                        setState((s) => ({ ...s, [def.key]: { ...(s[def.key] ?? {}), [f.name]: e.target.value } }))
                      }
                    />
                  </label>
                ))}
                <div className="flex items-center justify-between pt-1">
                  <span className={`text-[10px] ${testing[def.key] === "fail" ? "text-red-600 dark:text-red-400" : "text-emerald-600 dark:text-emerald-400"}`}>
                    {testMsg[def.key] ?? ""}
                  </span>
                  <button
                    type="button"
                    className="rounded-md border border-slate-300 px-2.5 py-1 text-xs text-slate-600 hover:bg-slate-100 disabled:opacity-50 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800"
                    disabled={testing[def.key] === "busy"}
                    onClick={() => void handleTest(def.key, def.label)}
                  >
                    {testing[def.key] === "busy" ? "测试中…" : `测试连接`}
                  </button>
                </div>
              </div>
            </div>
          ))}
        </div>
      )}
    </section>
  );
}
