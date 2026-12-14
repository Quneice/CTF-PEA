// components/httpintercept/InterceptControlBar.tsx — HTTP 拦截控制条:
// 拦截开关、超时/规则配置、专用浏览器启动(桌面绑定,非桌面给提示)、CA 下载/安装。
import { useEffect, useState } from "react";
import { useHttpInterceptStore, type InterceptRule } from "../../stores/useHttpInterceptStore";
import { useToastStore } from "../../stores/useToastStore";
import { useSystemSettingsStore } from "../../stores/useSystemSettingsStore";
import { api } from "../../lib/api";
import { apiDownload } from "../../lib/download";

const BTN =
  "inline-flex items-center gap-1 rounded-md border border-slate-300 px-2.5 py-1 text-slate-600 hover:bg-slate-100 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800";
const BTN_PRIMARY =
  "inline-flex items-center gap-1 rounded-md bg-emerald-600 px-2.5 py-1 text-white hover:bg-emerald-500 disabled:cursor-not-allowed disabled:opacity-50";
const INPUT =
  "rounded-md border border-slate-300 bg-transparent px-2 py-1 text-sm dark:border-slate-700";

export default function InterceptControlBar() {
  const state = useHttpInterceptStore((s) => s.state);
  const toggle = useHttpInterceptStore((s) => s.toggle);
  const saveConfig = useHttpInterceptStore((s) => s.saveConfig);
  const push = useToastStore((s) => s.push);

  const [timeoutText, setTimeoutText] = useState("60");
  const [host, setHost] = useState("");
  const [path, setPath] = useState("");
  const [browserHint, setBrowserHint] = useState("");
  const [browserName, setBrowserName] = useState("");
  const [busy, setBusy] = useState(false);
  /** 流量捕获开关(null=未知:加载失败则不渲染徽标) */
  const [captureOn, setCaptureOn] = useState<boolean | null>(null);

  // 桌面运行时探测浏览器,按钮上给出将拉起的目标;服务端模式无绑定。
  useEffect(() => {
    const detect = window.go?.main?.App?.BrowserDetect;
    if (!detect) return;
    detect()
      .then((info) => setBrowserName(info.name))
      .catch((e) => setBrowserHint(e instanceof Error ? e.message : String(e)));
  }, []);

  // 状态加载后同步一次超时输入(此后用户输入不再被覆盖)。
  useEffect(() => {
    if (state && timeoutText === "60" && state.timeout_seconds !== 60) {
      setTimeoutText(String(state.timeout_seconds));
    }
  }, [state, timeoutText]);

  // 捕获状态徽标(spec §4:关时提示并支持一键开启);加载失败静默隐藏。
  useEffect(() => {
    api<{ traffic_capture?: boolean }>("/api/settings")
      .then((s) => setCaptureOn(!!s.traffic_capture))
      .catch(() => setCaptureOn(null));
  }, []);

  async function enableCapture() {
    await withBusy(async () => {
      try {
        await api("/api/settings", {
          method: "PUT",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ traffic_capture: true }),
        });
        setCaptureOn(true);
        push("已开启流量捕获,MITM 代理开始记录", "success");
      } catch (e) {
        push(e instanceof Error ? e.message : "开启流量捕获失败", "error");
      }
    });
  }

  async function withBusy(fn: () => Promise<void>) {
    if (busy) return;
    setBusy(true);
    try {
      await fn();
    } finally {
      setBusy(false);
    }
  }

  async function addRule() {
    const rules: InterceptRule[] = [...(state?.rules ?? []), { host: host.trim(), path: path.trim() }];
    await withBusy(async () => {
      try {
        await saveConfig(rules, Number(timeoutText) || 0);
        setHost("");
        setPath("");
        push("已添加拦截规则", "success");
      } catch (e) {
        push(e instanceof Error ? e.message : "保存规则失败", "error");
      }
    });
  }

  async function removeRule(idx: number) {
    const rules = (state?.rules ?? []).filter((_, i) => i !== idx);
    await withBusy(async () => {
      try {
        await saveConfig(rules, Number(timeoutText) || 0);
        push("已移除拦截规则", "success");
      } catch (e) {
        push(e instanceof Error ? e.message : "保存规则失败", "error");
      }
    });
  }

  async function saveTimeout() {
    await withBusy(async () => {
      try {
        await saveConfig(state?.rules ?? [], Number(timeoutText) || 0);
        push("已保存拦截配置", "success");
      } catch (e) {
        push(e instanceof Error ? e.message : "保存配置失败", "error");
      }
    });
  }

  async function launchBrowser() {
    const launch = window.go?.main?.App?.BrowserLaunch;
    if (!launch) {
      setBrowserHint("仅桌面版可用;浏览器模式请手动将浏览器代理指向本工具 MITM 地址");
      return;
    }
    await withBusy(async () => {
      try {
        let base = "";
        try {
          base = await window.go!.main!.App!.BackendAddr();
        } catch {
          // BackendAddr 失败则退回当前 origin
        }
        const res = await launch((base || window.location.origin).replace(/\/$/, "") + "/http-intercept");
        // 桌面端启动浏览器会自动开启流量捕获；同步本地徽标与顶栏开关，
        // 避免设置 store 仍显示“抓包关”。
        setCaptureOn(true);
        const settingsState = useSystemSettingsStore.getState();
        if (settingsState.settings) {
          useSystemSettingsStore.setState({ settings: { ...settingsState.settings, trafficCapture: true } });
        } else {
          void settingsState.load();
        }
        push(`已启动专用浏览器(PID ${res.pid},代理 ${res.proxyAddr})`, "success");
      } catch (e) {
        setBrowserHint(e instanceof Error ? e.message : String(e));
        push("启动浏览器失败,见控制条提示", "error");
      }
    });
  }

  async function downloadCA() {
    await withBusy(async () => {
      try {
        await apiDownload("/api/traffic/ca.pem");
        push("CA 证书已下载", "success");
      } catch (e) {
        push(e instanceof Error ? e.message : "下载 CA 失败", "error");
      }
    });
  }

  async function installCA() {
    await withBusy(async () => {
      try {
        await api<{ ok: boolean }>("/api/traffic/ca/install", { method: "POST" });
        push("CA 已安装到当前用户证书库", "success");
      } catch (e) {
        push(e instanceof Error ? e.message : "安装 CA 失败", "error");
      }
    });
  }

  return (
    <div className="flex flex-wrap items-center gap-2 rounded-md border border-slate-200 p-2 text-sm dark:border-slate-800">
      <button
        type="button"
        className={state?.enabled ? BTN_PRIMARY : BTN}
        disabled={!state || busy}
        onClick={() => void withBusy(toggle)}
      >
        {state?.enabled ? "停止拦截" : "开启拦截"}
      </button>

      {captureOn === false ? (
        <>
          <span className="inline-flex items-center gap-1 rounded bg-amber-100 px-2 py-0.5 text-xs text-amber-700 dark:bg-amber-900/40 dark:text-amber-300">
            捕获未开启
          </span>
          <button type="button" className={BTN} disabled={busy} onClick={() => void enableCapture()}>
            一键开启
          </button>
        </>
      ) : null}

      <label className="flex items-center gap-1">
        超时(秒)
        <input
          className={INPUT + " w-16"}
          type="number"
          min={1}
          max={3600}
          value={timeoutText}
          onChange={(e) => setTimeoutText(e.target.value)}
        />
      </label>
      <button type="button" className={BTN} disabled={busy} onClick={() => void saveTimeout()}>
        保存配置
      </button>

      <span className="mx-1 h-5 w-px bg-slate-200 dark:bg-slate-700" />

      {(state?.rules ?? []).map((r, i) => (
        <span
          key={`${r.host}:${r.path}:${i}`}
          className="inline-flex items-center gap-1 rounded bg-slate-100 px-2 py-0.5 text-xs dark:bg-slate-800"
        >
          {r.host || "*"}
          {r.path ? r.path : ""}
          <button
            type="button"
            aria-label={`移除规则 ${r.host || "*"}${r.path}`}
            className="text-slate-400 hover:text-rose-500"
            onClick={() => void removeRule(i)}
          >
            ×
          </button>
        </span>
      ))}
      <input
        className={INPUT + " w-32"}
        placeholder="Host 包含"
        value={host}
        onChange={(e) => setHost(e.target.value)}
      />
      <input
        className={INPUT + " w-32"}
        placeholder="Path 包含"
        value={path}
        onChange={(e) => setPath(e.target.value)}
      />
      <button type="button" className={BTN} disabled={busy} onClick={() => void addRule()}>
        添加规则
      </button>

      <span className="mx-1 h-5 w-px bg-slate-200 dark:bg-slate-700" />

      <button type="button" className={BTN} disabled={busy} onClick={() => void launchBrowser()}>
        {browserName ? `启动浏览器(${browserName})` : "启动浏览器"}
      </button>
      <button type="button" className={BTN} disabled={busy} onClick={() => void downloadCA()}>
        下载 CA
      </button>
      <button type="button" className={BTN} disabled={busy} onClick={() => void installCA()}>
        安装 CA
      </button>

      {browserHint ? (
        <p className="w-full text-xs text-amber-600 dark:text-amber-400">{browserHint}</p>
      ) : null}
    </div>
  );
}
