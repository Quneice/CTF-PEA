// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { setApiBase, setApiToken } from '@/lib/api';
import { useFuzzStore } from '@/stores/useFuzzStore';
import FuzzCaptchaPanel from '../FuzzCaptchaPanel';

// 面板契约:模板含 {{captcha}} 时渲染策略/探测;探测结果表着色;拉验证码显示图片。

function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
}

const fetchMock = vi.fn<typeof fetch>();

function renderPanel() {
  useFuzzStore.setState({
    templateText: 'POST http://h/login HTTP/1.1\r\nHost: h\r\n\r\nu=admin&pwd={{pwd}}&captcha={{captcha}}',
  });
  return render(<FuzzCaptchaPanel positions={['pwd', 'captcha']} />);
}

beforeEach(() => {
  vi.stubGlobal('fetch', fetchMock);
  fetchMock.mockReset();
  setApiBase('http://test.local');
  setApiToken(null);
  useFuzzStore.getState().reset();
  useFuzzStore.setState({
    templateText: 'POST http://h/login HTTP/1.1\r\nHost: h\r\n\r\nu=admin&pwd={{pwd}}&captcha={{captcha}}',
  });
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  useFuzzStore.getState().reset();
});

describe('FuzzCaptchaPanel', () => {
  it('模板无 captcha 位置时仅提示', () => {
    useFuzzStore.setState({ templateText: 'GET http://h/ HTTP/1.1\r\nHost: h\r\n\r\n' });
    render(<FuzzCaptchaPanel positions={['x']} />);
    expect(screen.getByText(/标记验证码位置/)).toBeTruthy();
  });

  it('展开后渲染策略/探测/拉验证码/成功关键词/命中即停', () => {
    renderPanel();
    fireEvent.click(screen.getByText('验证码绕过'));
    expect(screen.getByLabelText('策略')).toBeTruthy();
    expect(screen.getByRole('button', { name: /探测绕过/ })).toBeTruthy();
    expect(screen.getByRole('button', { name: '拉取验证码' })).toBeTruthy();
    expect(screen.getByLabelText(/成功关键词/)).toBeTruthy();
    expect(screen.getByLabelText('命中即停')).toBeTruthy();
    expect(screen.getByLabelText(/验证码包/)).toBeTruthy();
  });

  it('探测提交并渲染判定表', async () => {
    renderPanel();
    fireEvent.click(screen.getByText('验证码绕过'));
    fetchMock.mockClear();
    fetchMock.mockImplementation(async (input, init) => {
      expect(String(input)).toBe('http://test.local/api/fuzzer/captcha-probe');
      expect(JSON.parse(String(init?.body)).template_raw).toContain('{{captcha}}');
      return jsonResponse(200, [
        { strategy: 'omit', verdict: 'bypassed', evidence: '服务器未校验验证码字段' },
        { strategy: 'empty', verdict: 'enforced', evidence: '验证码错误' },
      ]);
    });
    fireEvent.click(screen.getByRole('button', { name: /探测绕过/ }));
    expect(await screen.findByText('omit')).toBeTruthy();
    expect(screen.getByText('bypassed')).toBeTruthy();
    expect(screen.getByText('enforced')).toBeTruthy();
  });

  it('拉取验证码显示图片与 Cookie', async () => {
    renderPanel();
    fireEvent.click(screen.getByText('验证码绕过'));
    fetchMock.mockClear();
    fetchMock.mockResolvedValueOnce(
      jsonResponse(200, { image_base64: 'aW1n', content_type: 'image/png', cookies: 'PHPSESSID=s1' }),
    );
    fireEvent.click(screen.getByRole('button', { name: '拉取验证码' }));
    const img = await screen.findByAltText('验证码');
    await waitFor(() => {
      expect((img as HTMLImageElement).src).toContain('aW1n');
    });
    expect(screen.getByText(/PHPSESSID=s1/)).toBeTruthy();
  });
});
