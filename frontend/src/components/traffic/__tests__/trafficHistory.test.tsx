// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import TrafficHistory from '../TrafficHistory';
import { setApiBase, setApiToken } from '@/lib/api';
import { useTrafficStatsStore } from '@/stores/useTrafficStatsStore';
import { useTrafficStore } from '@/stores/useTrafficStore';

// 行为契约(2026-12-01 流量页密度改版):
// - 「高级筛选」行默认收起,工具条切换按钮控制展开/收起
// - 行高压缩:单元格 py-1;行操作为图标按钮(aria-label 保留可访问名)

function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
}

const fetchMock = vi.fn<typeof fetch>();

const exchange = {
  id: 't1',
  ts: '2026-01-02T03:04:05+08:00',
  method: 'GET',
  host: 'example.com',
  url: 'http://example.com/path',
  status: 200,
  content_type: 'text/html',
  resp_len: 123,
};

beforeEach(() => {
  vi.stubGlobal('fetch', fetchMock);
  fetchMock.mockReset();
  setApiBase('http://test.local');
  setApiToken(null);
  fetchMock.mockImplementation(async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url.includes('/api/traffic/hosts')) return jsonResponse(200, { hosts: [] });
    if (url.includes('/api/traffic?')) {
      return jsonResponse(200, {
        enabled: true,
        proxy: '127.0.0.1:8080',
        count: 1,
        total: 1,
        page: 0,
        size: 50,
        exchanges: [exchange],
      });
    }
    return jsonResponse(404, { error: 'unexpected ' + url });
  });
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  useTrafficStore.getState().reset();
  useTrafficStatsStore.getState().reset();
});

function renderHistory() {
  return render(
    <MemoryRouter>
      <TrafficHistory />
    </MemoryRouter>,
  );
}

describe('TrafficHistory 高级筛选收起', () => {
  it('默认收起:高级筛选输入不可见,点击切换按钮后展开', async () => {
    renderHistory();
    expect(await screen.findByText('example.com')).toBeTruthy();
    expect(screen.queryByPlaceholderText('响应正文包含…')).toBeNull();
    expect(screen.queryByPlaceholderText('路径包含…')).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: /高级筛选/ }));
    expect(screen.getByPlaceholderText('响应正文包含…')).toBeTruthy();
    expect(screen.getByPlaceholderText('路径包含…')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: /高级筛选/ }));
    expect(screen.queryByPlaceholderText('响应正文包含…')).toBeNull();
  });
});

describe('TrafficHistory 行密度', () => {
  it('单元格 py-1 紧凑留白', async () => {
    renderHistory();
    const cell = await screen.findByText('example.com');
    const td = cell.closest('td');
    expect(td?.className).toContain('py-1');
    expect(td?.className).not.toContain('py-2');
  });

  it('行操作为图标按钮:aria-label 可访问,无可见文字', async () => {
    renderHistory();
    const btn = await screen.findByRole('button', { name: '发送到 Repeater' });
    expect(btn.textContent).toBe('');
    expect(btn.getAttribute('title')).toBeTruthy();
  });
});

describe('TrafficHistory 统计视图', () => {
  it('切到统计后加载聚合并隐藏列表', async () => {
    fetchMock.mockImplementation(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes('/api/traffic/hosts')) return jsonResponse(200, { hosts: [] });
      if (url.includes('/api/traffic/stats')) {
        return jsonResponse(200, {
          enabled: true,
          count: 0,
          hosts: 0,
          endpoints: 0,
          protocols: [],
          methods: [],
          addresses: [],
          address_total: 0,
        });
      }
      if (url.includes('/api/traffic?')) {
        return jsonResponse(200, { enabled: true, proxy: '127.0.0.1:8080', count: 1, total: 1, page: 0, size: 50, exchanges: [exchange] });
      }
      return jsonResponse(404, { error: 'unexpected ' + url });
    });

    renderHistory();
    expect(await screen.findByText('example.com')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: '统计' }));

    expect(await screen.findByText('流量统计')).toBeTruthy();
    expect(screen.getByText('当前筛选下没有流量')).toBeTruthy();
    expect(screen.queryByText('example.com')).toBeNull();
    await waitFor(() => expect(fetchMock.mock.calls.some((c) => String(c[0]).includes('/api/traffic/stats'))).toBe(true));
  });
});
