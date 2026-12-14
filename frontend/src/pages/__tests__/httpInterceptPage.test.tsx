// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import HttpInterceptPage from '../HttpInterceptPage';
import { setApiBase, setApiToken } from '@/lib/api';
import { useHttpInterceptStore } from '@/stores/useHttpInterceptStore';
import { useRepeaterStore } from '@/stores/useRepeaterStore';
import { useSystemSettingsStore } from '@/stores/useSystemSettingsStore';
import type { SystemSettings } from '@/lib/types';

// 页面契约(Task 5 brief):
// - 控制条:拦截开关、超时输入、规则编辑、启动浏览器、CA 下载/安装
// - 队列行:方法/URL/方向/倒计时;选中项显示 raw 编辑器
// - 「修改后放行」→ decide 带 draft;「发送到重放器」→ importRaw + 跳 /repeater
// - 非桌面运行时点「启动浏览器」给出提示(window.go 不存在)

function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
}

class FakeEventSource {
  static instances: FakeEventSource[] = [];
  url: string;
  closeSpy = vi.fn();
  closed = false;
  private listeners = new Map<string, ((ev: { data: string }) => void)[]>();
  constructor(url: string) {
    this.url = url;
    FakeEventSource.instances.push(this);
  }
  addEventListener(name: string, fn: (ev: { data: string }) => void) {
    const list = this.listeners.get(name) ?? [];
    list.push(fn);
    this.listeners.set(name, list);
  }
  removeEventListener(name: string, fn: (ev: { data: string }) => void) {
    this.listeners.set(name, (this.listeners.get(name) ?? []).filter((f) => f !== fn));
  }
  emit(name: string, data: unknown) {
    if (this.closed) return; // 真实 EventSource close() 后不再派发
    for (const fn of this.listeners.get(name) ?? []) fn({ data: JSON.stringify(data) });
  }
  close() {
    this.closed = true;
    this.closeSpy();
  }
}

const fetchMock = vi.fn<typeof fetch>();

const STATE = {
  enabled: true,
  rules: [],
  timeout_seconds: 60,
  max_pending: 200,
  pending_count: 2,
};

function entry(id: string, url: string, direction: 'request' | 'response', rawB64: string) {
  return {
    id,
    direction,
    method: 'GET',
    url,
    status_code: direction === 'response' ? 200 : 0,
    raw: rawB64,
    created_at: new Date().toISOString(),
    deadline: new Date(Date.now() + 59_000).toISOString(),
  };
}

const HELLO_B64 = 'SGVsbG8='; // "Hello"

function renderPage() {
  return render(
    <MemoryRouter initialEntries={['/http-intercept']}>
      <Routes>
        <Route path="/http-intercept" element={<HttpInterceptPage />} />
        <Route path="/repeater" element={<div>repeater-here</div>} />
      </Routes>
    </MemoryRouter>,
  );
}

beforeEach(() => {
  vi.stubGlobal('fetch', fetchMock);
  vi.stubGlobal('EventSource', FakeEventSource);
  FakeEventSource.instances = [];
  fetchMock.mockReset();
  setApiBase('http://test.local');
  setApiToken(null);
  useHttpInterceptStore.getState().reset();
  useRepeaterStore.getState().reset();
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  useHttpInterceptStore.getState().reset();
  useRepeaterStore.getState().reset();
});

describe('HttpInterceptPage', () => {
  it('渲染控制条:开关/超时/浏览器/CA', async () => {
    fetchMock.mockImplementation(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith('/api/traffic/intercept')) return jsonResponse(200, STATE);
      if (url.endsWith('/pending')) return jsonResponse(200, []);
      return jsonResponse(404, { error: 'unexpected ' + url });
    });
    renderPage();
    expect(await screen.findByRole('button', { name: '停止拦截' })).toBeTruthy();
    expect(screen.getByLabelText(/超时/)).toBeTruthy();
    expect(screen.getByRole('button', { name: /启动浏览器/ })).toBeTruthy();
    expect(screen.getByRole('button', { name: '下载 CA' })).toBeTruthy();
    expect(screen.getByRole('button', { name: '安装 CA' })).toBeTruthy();
    expect(screen.getByRole('button', { name: '保存配置' })).toBeTruthy();
  });

  it('队列行渲染方法/URL/方向/倒计时', async () => {
    fetchMock.mockImplementation(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith('/api/traffic/intercept')) return jsonResponse(200, STATE);
      if (url.endsWith('/pending'))
        return jsonResponse(200, [
          entry('p1', 'http://a.local/one', 'request', HELLO_B64),
          entry('p2', 'http://b.local/two', 'response', HELLO_B64),
        ]);
      return jsonResponse(404, { error: 'unexpected ' + url });
    });
    renderPage();
    expect(await screen.findByText('http://a.local/one')).toBeTruthy();
    expect(screen.getByText('http://b.local/two')).toBeTruthy();
    expect(screen.getAllByText('GET').length).toBe(2);
    expect(screen.getAllByText('请求').length).toBeGreaterThan(0);
    expect(screen.getAllByText('响应').length).toBeGreaterThan(0);
    expect(screen.getAllByText(/剩余 \d+s/).length).toBe(2);
  });

  it('选中项显示 raw 编辑器;修改后放行带上草稿', async () => {
    fetchMock.mockImplementation(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith('/api/traffic/intercept')) return jsonResponse(200, STATE);
      if (url.endsWith('/pending')) return jsonResponse(200, [entry('p1', 'http://a.local/one', 'request', HELLO_B64)]);
      if (url.endsWith('/decide')) {
        expect(String(input)).toContain('/pending/p1/decide');
        return jsonResponse(200, { ok: true });
      }
      return jsonResponse(404, { error: 'unexpected ' + url });
    });
    renderPage();
    fireEvent.click(await screen.findByText('http://a.local/one'));
    const editor = await screen.findByRole('textbox', { name: '报文编辑' });
    expect((editor as HTMLTextAreaElement).value).toBe('Hello');
    fireEvent.change(editor, { target: { value: 'Hello-modified' } });
    fetchMock.mockClear();
    fetchMock.mockResolvedValueOnce(jsonResponse(200, { ok: true }));
    fireEvent.click(screen.getByRole('button', { name: '修改后放行' }));
    await waitFor(() => {
      const decideCalls = fetchMock.mock.calls.filter((c) => String(c[0]).endsWith('/decide'));
      expect(decideCalls).toHaveLength(1);
      expect(JSON.parse(String(decideCalls[0][1]?.body))).toEqual({ action: 'forward_modified', raw: 'Hello-modified' });
    });
  });

  it('发送到重放器:requestText 更新并跳转 /repeater', async () => {
    fetchMock.mockImplementation(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith('/api/traffic/intercept')) return jsonResponse(200, STATE);
      if (url.endsWith('/pending')) return jsonResponse(200, [entry('p1', 'http://a.local/one', 'request', HELLO_B64)]);
      return jsonResponse(404, { error: 'unexpected ' + url });
    });
    renderPage();
    fireEvent.click(await screen.findByText('http://a.local/one'));
    fireEvent.click(await screen.findByRole('button', { name: '发送到重放器' }));
    expect(useRepeaterStore.getState().requestText).toBe('Hello');
    expect(screen.getByText('repeater-here')).toBeTruthy();
  });

  it('非桌面运行时点击启动浏览器给出提示', async () => {
    fetchMock.mockImplementation(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith('/api/traffic/intercept')) return jsonResponse(200, STATE);
      if (url.endsWith('/pending')) return jsonResponse(200, []);
      return jsonResponse(404, { error: 'unexpected ' + url });
    });
    renderPage();
    fireEvent.click(await screen.findByRole('button', { name: /启动浏览器/ }));
    expect(await screen.findByText(/仅桌面版|未检测到|不可用/)).toBeTruthy();
  });

  it('桌面启动浏览器成功后把捕获状态同步到顶栏 store', async () => {
    const launch = vi.fn().mockResolvedValue({ pid: 4321, proxyAddr: 'http://127.0.0.1:18888' });
    vi.stubGlobal('go', {
      main: {
        App: {
          BrowserLaunch: launch,
          BackendAddr: async () => 'http://test.local',
        },
      },
    });
    fetchMock.mockImplementation(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith('/api/traffic/intercept')) return jsonResponse(200, STATE);
      if (url.endsWith('/pending')) return jsonResponse(200, []);
      if (url === 'http://test.local/api/settings') return jsonResponse(200, { traffic_capture: false });
      return jsonResponse(404, { error: 'unexpected ' + url });
    });
    useSystemSettingsStore.setState({ settings: { trafficCapture: false } as SystemSettings, saving: false, error: null });

    renderPage();
    fireEvent.click(await screen.findByRole('button', { name: /启动浏览器/ }));

    await waitFor(() => expect(launch).toHaveBeenCalled());
    await waitFor(() => expect(useSystemSettingsStore.getState().settings?.trafficCapture).toBe(true));
  });
});

describe('HttpInterceptPage 捕获状态徽标', () => {
  it('捕获关闭时显示徽标,一键开启调 settings 端点', async () => {
    fetchMock.mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.endsWith('/api/traffic/intercept')) return jsonResponse(200, STATE);
      if (url.endsWith('/pending')) return jsonResponse(200, []);
      if (url === 'http://test.local/api/settings' && !init?.method) return jsonResponse(200, { traffic_capture: false });
      if (url === 'http://test.local/api/settings' && init?.method === 'PUT') {
        expect(JSON.parse(String(init.body))).toEqual({ traffic_capture: true });
        return jsonResponse(200, {});
      }
      return jsonResponse(404, { error: 'unexpected ' + url });
    });
    renderPage();
    const badge = await screen.findByText('捕获未开启');
    expect(badge).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: '一键开启' }));
    await waitFor(() => {
      const puts = fetchMock.mock.calls.filter(
        (c) => String(c[0]) === 'http://test.local/api/settings' && (c[1]?.method as string) === 'PUT',
      );
      expect(puts).toHaveLength(1);
      expect(JSON.parse(String(puts[0][1]?.body))).toEqual({ traffic_capture: true });
    });
  });
});
