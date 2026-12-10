// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import FuzzerPage from '../FuzzerPage';
import { setApiBase, setApiToken } from '@/lib/api';
import { useFuzzStore } from '@/stores/useFuzzStore';

// 页面契约(设计稿 §前端):
// - 模板编辑器 + 占位符 chips + 位置面板(字典/粘贴两源)+ 控制条(模式/并发/记录流量/预计总数/启动/停止)
// - 结果表:# / payload / 状态 / 长度 / 耗时,过滤条,行点击看响应原文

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
    if (this.closed) return;
    for (const fn of this.listeners.get(name) ?? []) fn({ data: JSON.stringify(data) });
  }
  close() {
    this.closed = true;
    this.closeSpy();
  }
}

const fetchMock = vi.fn<typeof fetch>();

function renderPage() {
  return render(
    <MemoryRouter>
      <FuzzerPage />
    </MemoryRouter>,
  );
}

beforeEach(() => {
  vi.stubGlobal('fetch', fetchMock);
  vi.stubGlobal('EventSource', FakeEventSource);
  FakeEventSource.instances = [];
  fetchMock.mockReset();
  // 默认兜底:字典列表为空
  fetchMock.mockImplementation(async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url.includes('/api/pentest-tools/dicts')) return jsonResponse(200, []);
    return jsonResponse(404, { error: 'unexpected ' + url });
  });
  setApiBase('http://test.local');
  setApiToken(null);
  useFuzzStore.getState().reset();
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  useFuzzStore.getState().reset();
});

describe('FuzzerPage', () => {
  it('渲染控制条与模板编辑器', () => {
    renderPage();
    expect(screen.getByLabelText('请求模板')).toBeTruthy();
    expect(screen.getByLabelText('攻击模式')).toBeTruthy();
    expect(screen.getByLabelText(/并发/)).toBeTruthy();
    expect(screen.getByLabelText(/记录到流量历史/)).toBeTruthy();
    expect(screen.getByRole('button', { name: '启动攻击' })).toBeTruthy();
    expect(screen.getByRole('button', { name: '停止攻击' })).toBeTruthy();
    expect(screen.getByText(/预计总数/)).toBeTruthy();
    // 模板无 {{captcha}} 时面板显示提示
    expect(screen.getByText(/标记验证码位置/)).toBeTruthy();
  });

  it('输入模板出现位置 chip,粘贴 payload 后预计总数更新', async () => {
    renderPage();
    const editor = screen.getByLabelText('请求模板') as HTMLTextAreaElement;
    fireEvent.change(editor, { target: { value: 'GET http://h/?u={{user}} HTTP/1.1\r\nHost: h\r\n\r\n' } });
    await screen.findByLabelText('位置 user 的字典(每行一个)');
    // 占位符行里的 chip
    const posRow = screen.getByText('占位符:').parentElement as HTMLElement;
    expect(within(posRow).getByText('user')).toBeTruthy();
    const raw = screen.getByLabelText('位置 user 的字典(每行一个)') as HTMLTextAreaElement;
    fireEvent.change(raw, { target: { value: 'admin\nroot' } });
    await waitFor(() => {
      expect(screen.getByText(/预计总数/).textContent).toContain('2');
    });
  });

  it('启动攻击调 POST 并连接 SSE', async () => {
    renderPage();
    const editor = screen.getByLabelText('请求模板') as HTMLTextAreaElement;
    fireEvent.change(editor, { target: { value: 'GET http://h/?u={{user}} HTTP/1.1\r\nHost: h\r\n\r\n' } });
    const raw = await screen.findByLabelText('位置 user 的字典(每行一个)');
    fireEvent.change(raw, { target: { value: 'a\nb' } });
    fetchMock.mockClear();
    fetchMock.mockImplementation(async (input, init) => {
      if (String(input) === 'http://test.local/api/fuzzer/attacks' && init?.method === 'POST') {
        expect(JSON.parse(String(init.body)).payloads).toEqual({ user: ['a', 'b'] });
        return jsonResponse(200, { attack_id: 'fz7', total: 2 });
      }
      if (String(input).includes('/api/pentest-tools/dicts')) return jsonResponse(200, []);
      return jsonResponse(404, { error: 'unexpected ' + String(input) });
    });
    fireEvent.click(screen.getByRole('button', { name: '启动攻击' }));
    await waitFor(() => {
      expect(useFuzzStore.getState().attackId).toBe('fz7');
    });
    expect(FakeEventSource.instances).toHaveLength(1);
    expect(FakeEventSource.instances[0].url).toContain('/api/fuzzer/attacks/fz7/stream');
  });

  it('SSE 结果入表,过滤条按状态过滤,行点击看响应', async () => {
    useFuzzStore.setState({ attackId: 'fz1' });
    renderPage();
    // 页面挂载会 acquire 连接已有会话
    const es = await waitFor(() => {
      if (!FakeEventSource.instances.length) throw new Error('not connected');
      return FakeEventSource.instances[0];
    });
    es.emit('snapshot', [
      { index: 0, combo: { u: 'a' }, status: 200, resp_len: 120, elapsed_ms: 11, body: 'ok-body' },
      { index: 1, combo: { u: 'b' }, status: 404, resp_len: 20, elapsed_ms: 5, body: 'nf-body' },
    ]);
    expect(await screen.findByText('404')).toBeTruthy();
    expect(screen.getByText('200')).toBeTruthy();
    expect(screen.getByText('120')).toBeTruthy();
    expect(screen.getByText('11ms')).toBeTruthy();
    // 过滤状态 404
    fireEvent.change(screen.getByLabelText(/状态码/), { target: { value: '404' } });
    expect(screen.getByText('404')).toBeTruthy();
    expect(screen.queryByText('200')).toBeNull();
    // 行点击查看响应
    fireEvent.click(screen.getByText('404'));
    expect(await screen.findByText('nf-body')).toBeTruthy();
  });
});
