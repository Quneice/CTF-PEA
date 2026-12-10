/**
 * Global page-tab identity and labels.
 *
 * A tab is identified by pathname for ordinary pages and by pathname+query for
 * pages whose query selects an entity (finding case, agent detail). Task detail
 * ?tab=... is deliberately not part of the key: switching a task's internal tab
 * must not spawn another global tab.
 */
const STATIC_TITLES: Record<string, string> = {
  '/': '仪表盘',
  '/chat': '对话',
  '/tasks': '任务',
  '/assets': '资产',
  '/recon': '侦察工作台',
  '/traffic': '流量',
  '/repeater': '重放器',
  '/commands': '命令',
  '/llm-records': 'LLM 记录',
  '/schedules': '计划任务',
  '/findings': '漏洞发现',
  '/pentest-tools': '渗透工具',
  '/nday': 'Nday 漏洞库',
  '/sync': '同步',
  '/workspace': '工作空间',
  '/agents': 'Agents',
  '/mcp': 'MCP',
  '/skills': '技能',
  '/tools': '工具',
  '/notify': '通知',
  '/intercept': '拦截审批',
  '/intercept/assets': '资产拦截规则',
  '/intercept/approvals': '审批队列',
  '/logs': '日志',
  '/settings': '设置',
  '/settings/llm': 'LLM 配置',
  '/system/settings': '系统设置',
};

/** Query-selected entity pages: include the query so two findings stay distinct. */
function usesQueryKey(pathname: string): boolean {
  return pathname === '/findings/detail' || pathname === '/findings/case' || pathname === '/agents/detail';
}

export function pageTabKey(pathname: string, search: string): string {
  return usesQueryKey(pathname) ? pathname + search : pathname;
}

export function pageTabTitle(
  pathname: string,
  search: string,
  toolNames?: Map<string, string>,
): string {
  if (STATIC_TITLES[pathname]) return STATIC_TITLES[pathname];

  if (pathname.startsWith('/pentest-tools/')) {
    const id = decodeURIComponent(pathname.slice('/pentest-tools/'.length));
    return toolNames?.get(id) ?? `工具 · ${id}`;
  }
  if (pathname.startsWith('/tasks/')) {
    return `任务 #${pathname.slice('/tasks/'.length)}`;
  }
  if (pathname === '/findings/detail') {
    const id = new URLSearchParams(search).get('id');
    return id ? `漏洞 #${id}` : '漏洞详情';
  }
  if (pathname === '/findings/case') {
    const id = new URLSearchParams(search).get('id');
    return id ? `案例 #${id}` : '漏洞案例';
  }
  if (pathname === '/agents/detail') {
    const key = new URLSearchParams(search).get('key');
    return key ? `Agent · ${key}` : 'Agent 编辑';
  }
  return pathname;
}
