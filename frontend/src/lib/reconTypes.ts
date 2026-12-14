// 侦察工作台类型。与 server 端 db.ReconRecord/ReconTarget JSON 对齐(snake_case)。

export interface ReconTarget {
  target: string;
  root_domain?: string;
  tools: number;
  last_seen: string;
}

export interface ReconRecord {
  id: number;
  job_id: string;
  tool_id: string;
  target: string;
  root_domain?: string;
  params?: Record<string, unknown>;
  summary: Record<string, unknown>;
  stdout_tail?: string;
  job_created_at: string;
  ingested_at?: string;
}

/** 工作台内置的 6 个侦察工具(顺序即 tab 顺序)。 */
export const RECON_TOOLS: { id: string; label: string }[] = [
  { id: 'pentest.scan.dir-enum', label: '目录枚举' },
  { id: 'pentest.scan.param-discover', label: '隐藏参数' },
  { id: 'pentest.scan.port-scan', label: '端口扫描' },
  { id: 'pentest.scan.web-fingerprint', label: 'Web 指纹' },
  { id: 'pentest.scan.subdomain-enum', label: '子域名枚举' },
  { id: 'pentest.scan.jsfinder', label: 'JS 接口提取' },
  { id: 'web.http_headers', label: 'HTTP 响应头' },
];
