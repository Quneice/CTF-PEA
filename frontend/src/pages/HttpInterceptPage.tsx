// pages/HttpInterceptPage.tsx — Burp 式 HTTP 拦截工作台(/http-intercept)。
// 挂载即拉状态+队列并建立 SSE 订阅(refcount),卸载释放;
// 流量捕获未启用(server 端点 503)时给出降级提示,其余区块不渲染。
import { useEffect } from "react";
import { useHttpInterceptStore } from "../stores/useHttpInterceptStore";
import InterceptControlBar from "../components/httpintercept/InterceptControlBar";
import PendingQueue from "../components/httpintercept/PendingQueue";
import RawMessageEditor from "../components/httpintercept/RawMessageEditor";

export default function HttpInterceptPage() {
  const available = useHttpInterceptStore((s) => s.available);
  const load = useHttpInterceptStore((s) => s.load);
  const acquire = useHttpInterceptStore((s) => s.acquire);
  const release = useHttpInterceptStore((s) => s.release);

  useEffect(() => {
    void load();
    acquire();
    // load/acquire/release 均为 zustand action,引用稳定,只挂载时执行一次
    // eslint-disable-next-line react-hooks/exhaustive-deps
    return () => release();
  }, []);

  if (!available) {
    return (
      <div className="flex h-full min-h-0 items-center justify-center p-6">
        <div className="max-w-md text-center text-sm text-slate-500 dark:text-slate-400">
          <p className="mb-2 font-medium text-slate-700 dark:text-slate-200">流量捕获未启用</p>
          <p>HTTP 拦截依赖流量捕获(MITM 代理)。请在设置中开启「流量捕获」,或从桌面端「启动浏览器」自动开启。</p>
        </div>
      </div>
    );
  }

  return (
    <div className="flex h-full min-h-0 w-full flex-col gap-2 p-2">
      <InterceptControlBar />
      <div className="grid min-h-0 flex-1 grid-cols-1 gap-2 lg:grid-cols-[minmax(300px,2fr)_3fr]">
        <PendingQueue />
        <RawMessageEditor />
      </div>
    </div>
  );
}
