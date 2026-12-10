interface CodeBlockProps {
  code: string;
  language?: 'json' | 'http' | 'text';
  /** 滚动区最大高度(CSS maxHeight 值);缺省 24rem */
  maxHeight?: number | string;
}

// 响应状态行(HTTP/1.1 200 OK …):http 语言以首个匹配行切分请求/响应两段
const RESP_STATUS_RE = /^HTTP\/[\d.]+\s+\d/;

/** 代码块:深色面板 + 行号列;json 自动美化缩进,http 按请求/响应分段着色。 */
export default function CodeBlock({ code, language = 'text', maxHeight }: CodeBlockProps) {
  const text = language === 'json' ? prettyJson(code) : code;
  const lines = text.split('\n');
  const respStart = language === 'http' ? lines.findIndex((l) => RESP_STATUS_RE.test(l)) : -1;

  return (
    <div
      data-testid="code-scroll"
      className="overflow-auto rounded-lg border border-slate-800 bg-slate-950 font-mono text-xs leading-5 text-slate-100"
      style={{ maxHeight: maxHeight ?? '24rem' }}
    >
      <div className="flex min-w-full">
        <div
          aria-hidden="true"
          data-testid="code-gutter"
          className="shrink-0 select-none border-r border-slate-800 px-2 py-2 text-right text-slate-500"
        >
          {lines.map((_, i) => (
            <div key={i}>{i + 1}</div>
          ))}
        </div>
        <div data-testid="code-lines" className="min-w-0 flex-1 py-2 pl-3 pr-2">
          {lines.map((ln, i) => (
            <div key={i} className={`whitespace-pre ${httpLineClass(language, i, respStart)}`}>
              {ln === '' ? ' ' : ln}
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}

/** JSON 美化(2 空格缩进);解析失败原样返回。 */
function prettyJson(code: string): string {
  try {
    return JSON.stringify(JSON.parse(code), null, 2);
  } catch {
    return code;
  }
}

/** http 分段着色:响应状态行起为响应段(amber),之前为请求段(sky)。 */
function httpLineClass(language: string, index: number, respStart: number): string {
  if (language !== 'http') return '';
  return respStart >= 0 && index >= respStart ? 'text-amber-200' : 'text-sky-300';
}
