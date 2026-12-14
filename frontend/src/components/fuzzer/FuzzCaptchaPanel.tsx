// components/fuzzer/FuzzCaptchaPanel.tsx — 验证码绕过面板:
// 策略/参数、六策略一键探测(判定表)、验证码包拉图(手动看图)、成功关键词+命中即停。
import { useEffect, useState } from "react";
import { ChevronDown, ChevronRight } from "lucide-react";
import { useFuzzStore } from "../../stores/useFuzzStore";
import ResizableTable from "../common/ResizableTable";

const BTN =
  "inline-flex items-center gap-1 rounded-md border border-slate-300 px-2.5 py-1 text-xs text-slate-600 hover:bg-slate-100 disabled:cursor-not-allowed disabled:opacity-50 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800";
const INPUT =
  "rounded-md border border-slate-300 bg-transparent px-2 py-1 text-xs dark:border-slate-700";

const MODES = [
  { value: "none", label: "无(不处理验证码)" },
  { value: "empty", label: "空值(字段留空)" },
  { value: "wildcard", label: "万用值" },
  { value: "fixed", label: "固定复用(手动输值)" },
  { value: "ocr", label: "OCR 识别(每次拉图)" },
];

const VERDICT_STYLE: Record<string, string> = {
  bypassed: "text-emerald-600 dark:text-emerald-400",
  enforced: "text-rose-500",
  unknown: "text-amber-600 dark:text-amber-400",
};

export default function FuzzCaptchaPanel({ positions }: { positions: string[] }) {
  const captchaMode = useFuzzStore((s) => s.captchaMode);
  const setCaptchaMode = useFuzzStore((s) => s.setCaptchaMode);
  const captchaValue = useFuzzStore((s) => s.captchaValue);
  const setCaptchaValue = useFuzzStore((s) => s.setCaptchaValue);
  const captchaRaw = useFuzzStore((s) => s.captchaRaw);
  const setCaptchaRaw = useFuzzStore((s) => s.setCaptchaRaw);
  const ocrBackend = useFuzzStore((s) => s.ocrBackend);
  const setOcrBackend = useFuzzStore((s) => s.setOcrBackend);
  const ocrBackends = useFuzzStore((s) => s.ocrBackends);
  const loadOcrBackends = useFuzzStore((s) => s.loadOcrBackends);
  const hitKeywords = useFuzzStore((s) => s.hitKeywords);
  const setHitKeywords = useFuzzStore((s) => s.setHitKeywords);
  const stopOnHit = useFuzzStore((s) => s.stopOnHit);
  const toggleStopOnHit = useFuzzStore((s) => s.toggleStopOnHit);
  const probeResults = useFuzzStore((s) => s.probeResults);
  const probing = useFuzzStore((s) => s.probing);
  const probe = useFuzzStore((s) => s.probe);
  const captchaImage = useFuzzStore((s) => s.captchaImage);
  const captchaCookies = useFuzzStore((s) => s.captchaCookies);
  const fetchCaptchaImage = useFuzzStore((s) => s.fetchCaptchaImage);
  const push = useFuzzStore((s) => s.error);
  const [open, setOpen] = useState(false);

  // 仅在模板含 {{captcha}} 时才有意义
  const relevant = positions.includes("captcha");

  useEffect(() => {
    if (open && relevant) void loadOcrBackends();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, relevant]);

  if (!relevant) {
    return (
      <div className="text-xs text-slate-400">
        提示:在模板中用 {'{{captcha}}'} 标记验证码位置后,这里可以配置绕过策略与探测。
      </div>
    );
  }

  return (
    <div className="rounded-md border border-slate-200 dark:border-slate-800">
      <button
        type="button"
        className="flex w-full items-center gap-1 px-2 py-1.5 text-xs font-medium text-slate-600 dark:text-slate-300"
        onClick={() => setOpen((v) => !v)}
      >
        {open ? <ChevronDown className="h-3.5 w-3.5" /> : <ChevronRight className="h-3.5 w-3.5" />}
        验证码绕过
      </button>
      {open && (
        <div className="flex flex-col gap-2 border-t border-slate-100 p-2 dark:border-slate-800">
          <div className="flex flex-wrap items-center gap-2 text-xs">
            <label className="flex items-center gap-1">
              策略
              <select className={INPUT} value={captchaMode} onChange={(e) => setCaptchaMode(e.target.value)}>
                {MODES.map((m) => (
                  <option key={m.value} value={m.value}>
                    {m.label}
                  </option>
                ))}
              </select>
            </label>
            {(captchaMode === "wildcard" || captchaMode === "fixed") && (
              <label className="flex items-center gap-1">
                验证码值
                <input
                  className={INPUT + " w-24"}
                  value={captchaValue}
                  onChange={(e) => setCaptchaValue(e.target.value)}
                  placeholder={captchaMode === "wildcard" ? "0000" : "手动输值"}
                />
              </label>
            )}
            <button type="button" className={BTN} onClick={() => void fetchCaptchaImage()}>
              拉取验证码
            </button>
          </div>

          <label className="flex flex-col gap-1 text-xs">
            验证码包(拉取验证码图片的 raw 请求;响应 Set-Cookie 会自动带入登录包)
            <textarea
              className="h-16 resize-none rounded-md border border-slate-300 bg-transparent p-1.5 font-mono text-xs dark:border-slate-700"
              spellCheck={false}
              value={captchaRaw}
              onChange={(e) => setCaptchaRaw(e.target.value)}
            />
          </label>

          {captchaImage ? (
            <div className="flex items-center gap-2">
              <img src={captchaImage} alt="验证码" className="h-10 rounded border border-slate-200 dark:border-slate-700" />
              {captchaCookies ? <span className="text-[11px] text-slate-400">Cookie: {captchaCookies}</span> : null}
            </div>
          ) : null}

          {captchaMode === "ocr" && (
            <div className="flex flex-wrap items-center gap-2 text-xs">
              <label className="flex items-center gap-1">
                OCR 后端
                <select className={INPUT} value={ocrBackend} onChange={(e) => setOcrBackend(e.target.value)}>
                  <option value="tesseract">tesseract{ocrBackends.tesseract === false ? "(未安装)" : ""}</option>
                  <option value="ddddocr">ddddocr{ocrBackends.ddddocr === false ? "(未安装)" : ""}</option>
                </select>
              </label>
              <span className="text-[11px] text-slate-400">
                {ocrBackends.tesseract || ocrBackends.ddddocr
                  ? "检测到可用后端"
                  : "未检测到 OCR 后端:可安装 tesseract 或 python ddddocr,或改用「固定复用」手动输值"}
              </span>
            </div>
          )}

          <div className="flex flex-wrap items-center gap-2 text-xs">
            <button type="button" className={BTN} disabled={probing} onClick={() => void probe()}>
              {probing ? "探测中…" : "探测绕过(六策略)"}
            </button>
            <label className="flex items-center gap-1">
              成功关键词
              <input
                className={INPUT + " w-40"}
                value={hitKeywords}
                onChange={(e) => setHitKeywords(e.target.value)}
                placeholder="flag{ / success,逗号分隔"
              />
            </label>
            <label className="flex items-center gap-1">
              <input type="checkbox" checked={stopOnHit} onChange={() => toggleStopOnHit()} />
              命中即停
            </label>
          </div>

          {probeResults && probeResults.length > 0 && (
            <ResizableTable tableId="fuzz-captcha" className="w-full text-left text-xs">
              <thead className="text-slate-500 dark:text-slate-400">
                <tr>
                  <th className="px-2 py-1">策略</th>
                  <th className="w-24 px-2 py-1">判定</th>
                  <th className="px-2 py-1">证据</th>
                </tr>
              </thead>
              <tbody>
                {probeResults.map((r) => (
                  <tr key={r.strategy} className="border-t border-slate-100 dark:border-slate-800">
                    <td className="px-2 py-1 font-mono">{r.strategy}</td>
                    <td className={`px-2 py-1 font-semibold ${VERDICT_STYLE[r.verdict] ?? ""}`}>{r.verdict}</td>
                    <td className="max-w-0 truncate px-2 py-1 text-slate-500 dark:text-slate-400" title={r.evidence}>
                      {r.evidence}
                    </td>
                  </tr>
                ))}
              </tbody>
            </ResizableTable>
          )}

          {push ? <p className="text-xs text-rose-500">{push}</p> : null}
        </div>
      )}
    </div>
  );
}
