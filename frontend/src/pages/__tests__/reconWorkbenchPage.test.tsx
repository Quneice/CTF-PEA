// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import ReconWorkbenchPage, { scopeForTarget } from '../ReconWorkbenchPage';
import { setApiBase, setApiToken } from '@/lib/api';
import { usePentestToolsStore } from '@/stores/usePentestToolsStore';
import { useReconStore } from '@/stores/useReconStore';

// 侦察工作台页面契约:
// - 6 个侦察工具 tab(目录枚举/端口扫描/Web 指纹/子域名枚举/JS 接口提取/HTTP 响应头)
// - 目标列表来自 GET /api/recon/targets;点选后拉取该目标的 records 做情报汇总
// - 默认 tab 渲染对应面板(dir-enum → 目标 URL 输入框)
const fetchMock = vi.fn<typeof fetch>();

function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
}

const dirEnumTool = {
  id: 'pentest.scan.dir-enum',
  name: '目录枚举',
  category: 'pentest.scan',
  version: '1.1.0',
  description: '字典枚举网站目录与文件',
  timeout_seconds: 600,
  params: [
    { name: 'target_url', type: 'str', required: true, description: '目标 URL' },
    { name: 'dict_id', type: 'str', required: false, default: 'builtin', description: '字典 ID' },
  ],
};

const targets = [
  { target: 'http://a.example.com', root_domain: 'example.com', tools: 2, last_seen: '2026-12-02T10:00:00Z' },
  { target: '192.168.1.0/24', tools: 1, last_seen: '2026-12-01T09:00:00Z' },
];

const records = [
  {
    id: 1,
    job_id: 'j1',
    tool_id: 'pentest.scan.web-fingerprint',
    target: 'http://a.example.com',
    root_domain: 'example.com',
    params: {},
    summary: { detected_cms: [{ cms_id: 'wordpress', name: 'WordPress', confidence: 0.9, source: 'builtin' }] },
    job_created_at: '2026-12-02T10:00:00Z',
  },
];

function mockApi() {
  fetchMock.mockImplementation((input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (init?.method === 'POST' && url === 'http://test.local/api/tasks') {
      return Promise.resolve(jsonResponse(201, { id: '42', name: 'x', description: 'x', goal: 'x' }));
    }
    if (init?.method === 'POST' && url === 'http://test.local/api/tasks/42/scope') {
      return Promise.resolve(jsonResponse(200, { task_id: 42 }));
    }
    if (url === 'http://test.local/api/recon/targets') return Promise.resolve(jsonResponse(200, { targets }));
    if (url.includes('/api/recon/records?target=http%3A%2F%2Fa.example.com'))
      return Promise.resolve(jsonResponse(200, { records }));
    if (url.includes('/api/recon/records')) return Promise.resolve(jsonResponse(200, { records: [] }));
    if (url.includes('/api/pentest-tools/tools/pentest.scan.dir-enum'))
      return Promise.resolve(jsonResponse(200, dirEnumTool));
    if (url.includes('/api/pentest-tools/tools')) return Promise.resolve(jsonResponse(200, { tools: [dirEnumTool] }));
    return Promise.reject(new TypeError('unexpected ' + url));
  });
}

function postBodies(): { url: string; body: Record<string, unknown> }[] {
  return fetchMock.mock.calls
    .filter(([, init]) => String(init?.method) === 'POST')
    .map(([url, init]) => ({ url: String(url), body: JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown> }));
}

beforeEach(() => {
  vi.stubGlobal('fetch', fetchMock);
  fetchMock.mockReset();
  mockApi();
  setApiBase('http://test.local');
  setApiToken(null);
  usePentestToolsStore.getState().reset();
  useReconStore.getState().reset();
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  usePentestToolsStore.getState().reset();
  useReconStore.getState().reset();
});

describe('ReconWorkbenchPage(侦察工作台)', () => {
  it('渲染 6 个侦察工具 tab', async () => {
    render(
      <MemoryRouter>
        <ReconWorkbenchPage />
      </MemoryRouter>,
    );
    for (const label of ['目录枚举', '端口扫描', 'Web 指纹', '子域名枚举', 'JS 接口提取', 'HTTP 响应头']) {
      expect(await screen.findByRole('tab', { name: label }), `tab ${label}`).toBeTruthy();
    }
  });

  it('目标列表点选后拉取该目标的情报汇总', async () => {
    render(
      <MemoryRouter>
        <ReconWorkbenchPage />
      </MemoryRouter>,
    );
    const item = await screen.findByText('http://a.example.com');
    fireEvent.click(item);
    // 预览行与 JSON 详情都含指纹名,断言至少一处渲染。
    const hits = await screen.findAllByText(/WordPress/);
    expect(hits.length).toBeGreaterThan(0);
  });

  it('默认渲染目录枚举面板的目标输入框', async () => {
    render(
      <MemoryRouter>
        <ReconWorkbenchPage />
      </MemoryRouter>,
    );
    expect(await screen.findByLabelText('目标 URL')).toBeTruthy();
  });

  it('选中目标后面板预填该目标', async () => {
    render(
      <MemoryRouter>
        <ReconWorkbenchPage />
      </MemoryRouter>,
    );
    const input = await screen.findByLabelText('目标 URL');
    expect((input as HTMLInputElement).value).toBe('');
    const item = await screen.findByText('http://a.example.com');
    fireEvent.click(item);
    // key 重挂载后 initialTarget 生效。
    expect(await screen.findByLabelText('目标 URL')).toBeTruthy();
    const prefilled = screen.getByLabelText('目标 URL') as HTMLInputElement;
    expect(prefilled.value).toBe('http://a.example.com');
  });

  it('一键发起:创建任务(情报入 goal)、登记 scope、跳转任务页', async () => {
    render(
      <MemoryRouter initialEntries={['/recon']}>
        <Routes>
          <Route path="/recon" element={<ReconWorkbenchPage />} />
          <Route path="/tasks/:id" element={<div>TASK-PAGE-42</div>} />
        </Routes>
      </MemoryRouter>,
    );
    const item = await screen.findByText('http://a.example.com');
    fireEvent.click(item);
    const launch = await screen.findByRole('button', { name: '发起 AI 渗透任务' });
    await new Promise((r) => setTimeout(r, 0)); // records 到位后按钮才可用
    fireEvent.click(launch);
    expect(await screen.findByText('TASK-PAGE-42')).toBeTruthy();

    const posts = postBodies();
    const create = posts.find((p) => p.url === 'http://test.local/api/tasks');
    expect(create, '应有 POST /api/tasks').toBeTruthy();
    expect(String(create!.body.goal)).toContain('侦察情报');
    expect(String(create!.body.goal)).toContain('WordPress');
    expect(create!.body.name).toBe('侦察: http://a.example.com');
    const scope = posts.find((p) => p.url === 'http://test.local/api/tasks/42/scope');
    expect(scope, '应有 POST /api/tasks/{id}/scope').toBeTruthy();
    // a.example.com 三段域名 → subdomain(精确主机,宁窄勿宽)。
    expect(scope!.body.kind).toBe('subdomain');
    expect(scope!.body.value).toBe('a.example.com');
    expect(scope!.body.reason).toBe('侦察工作台发起');
  });

  it('未选择目标时发起按钮禁用', async () => {
    render(
      <MemoryRouter>
        <ReconWorkbenchPage />
      </MemoryRouter>,
    );
    await screen.findByRole('tab', { name: '目录枚举' });
    const launch = screen.getByRole('button', { name: '发起 AI 渗透任务' });
    expect((launch as HTMLButtonElement).disabled).toBe(true);
  });
});

describe('scopeForTarget(授权边界映射)', () => {
  it('两段域名 → root_domain；三段以上 → subdomain(精确主机,防 eTLD+1 误扩)', () => {
    expect(scopeForTarget('example.com')).toEqual({ kind: 'root_domain', value: 'example.com' });
    expect(scopeForTarget('app.example.com')).toEqual({ kind: 'subdomain', value: 'app.example.com' });
    // 朴素 last-two-labels 会把 site.co.uk 映射成 root_domain co.uk——绝不允许。
    expect(scopeForTarget('http://site.co.uk')).toEqual({ kind: 'subdomain', value: 'site.co.uk' });
  });

  it('IP/CIDR/URL/IP-URL 各归其类;单标签返回 null', () => {
    expect(scopeForTarget('192.168.1.10')).toEqual({ kind: 'ip', value: '192.168.1.10' });
    expect(scopeForTarget('10.0.0.0/24')).toEqual({ kind: 'cidr', value: '10.0.0.0/24' });
    expect(scopeForTarget('http://1.2.3.4:8080/x')).toEqual({ kind: 'ip', value: '1.2.3.4' });
    expect(scopeForTarget('localhost')).toBeNull();
    expect(scopeForTarget('')).toBeNull();
  });
});
