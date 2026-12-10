import type { AssetDNSRecord, AssetTLSCertificate } from "@/lib/types";

export default function DnsTlsPanel({ dns, tls }: { dns: AssetDNSRecord[]; tls: AssetTLSCertificate[] }) {
  return (
    <section className="space-y-4 text-sm">
      <div>
        <h3 className="mb-2 text-xs font-semibold text-slate-500">DNS 记录</h3>
        {dns.length === 0 ? (
          <p className="text-xs text-slate-400">暂无 DNS 记录</p>
        ) : (
          <ul className="divide-y divide-slate-100 rounded-lg border border-slate-200 dark:divide-slate-800 dark:border-slate-800">
            {dns.map((r) => (
              <li key={r.id} className="flex items-center gap-2 px-3 py-1.5 text-xs">
                <span className="rounded bg-slate-100 px-1.5 py-0.5 font-mono text-[10px] dark:bg-slate-800">{r.recordType}</span>
                <span className="min-w-0 flex-1 truncate font-mono">{r.value}</span>
                {r.priority ? <span className="text-slate-400">prio {r.priority}</span> : null}
              </li>
            ))}
          </ul>
        )}
      </div>
      <div>
        <h3 className="mb-2 text-xs font-semibold text-slate-500">TLS 证书</h3>
        {tls.length === 0 ? (
          <p className="text-xs text-slate-400">暂无证书</p>
        ) : (
          <ul className="space-y-2">
            {tls.map((c) => (
              <li key={c.id} className="rounded-lg border border-slate-200 p-2 text-xs dark:border-slate-800">
                <p className="font-medium">{c.subject || c.sha256.slice(0, 16)}</p>
                <p className="text-slate-400">签发者 {c.issuer || "—"}</p>
                <p className="text-slate-400">
                  {c.notBefore || "—"} → {c.notAfter || "—"}
                </p>
                {c.san?.length ? <p className="break-all text-slate-500">SAN: {c.san.join(", ")}</p> : null}
              </li>
            ))}
          </ul>
        )}
      </div>
    </section>
  );
}
