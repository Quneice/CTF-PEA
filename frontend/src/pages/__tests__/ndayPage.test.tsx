// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import NdayPage from '../NdayPage';
import { setApiBase, setApiToken } from '@/lib/api';
import { useNdayStore } from '@/stores/useNdayStore';

const fetchMock = vi.fn<typeof fetch>();

function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
}

const statusBody = {
  root: 'C:\\lib',
  docs: 1,
  pocs: 0,
  build: { running: false, total: 1, done: 1 },
};

const summary = {
  id: 1,
  title: 'Confluence - Remote Code Execution',
  cve: 'CVE-2022-26134',
  vendor: 'Confluence',
  category: '知识共享WIKI',
  source: 'template',
  excerpt: 'Confluence OGNL RCE',
  has_related: false,
  mtime: 1,
};

const doc = {
  id: 1,
  source: 'template',
  category: '知识共享WIKI',
  category_code: 'S12',
  vendor: 'Confluence',
  vendor_code: 'S2',
  title: 'Confluence - Remote Code Execution',
  cve: 'CVE-2022-26134',
  tags: 'rce',
  rel_path: 'My_template/S12_知识共享WIKI/S2_Confluence/CVE-2022-26134.yaml',
  body: '# Confluence\n\n![shot](assets/shot.png)\n\nbody-text\n',
  excerpt: 'Confluence OGNL RCE',
  related_files: [],
  size: 1,
  mtime: 1,
};

beforeEach(() => {
  vi.stubGlobal('fetch', fetchMock);
  fetchMock.mockReset();
  setApiBase('http://test.local');
  setApiToken('jwt-test');
  useNdayStore.getState().reset();
  fetchMock.mockImplementation((input, init) => {
    const url = String(input);
    const method = init?.method ?? 'GET';
    if (url.includes('/api/nday/settings') && method === 'PUT') {
      return Promise.resolve(jsonResponse(200, { ...statusBody, root: 'C:\\new-lib' }));
    }
    if (url.includes('/api/nday/status')) return Promise.resolve(jsonResponse(200, statusBody));
    if (url.includes('/api/nday/reindex')) return Promise.resolve(jsonResponse(202, { started: true }));
    if (url.includes('/api/nday/docs/1')) return Promise.resolve(jsonResponse(200, doc));
    if (url.includes('/api/nday/search')) {
      return Promise.resolve(jsonResponse(200, { total: 1, items: [summary] }));
    }
    return Promise.resolve(jsonResponse(404, { error: 'not found' }));
  });
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  useNdayStore.getState().reset();
  setApiToken(null);
});

describe('NdayPage', () => {
  it('搜索、打开详情并按 token 加载相对图片', async () => {
    render(
      <MemoryRouter>
        <NdayPage />
      </MemoryRouter>,
    );
    const title = await screen.findByRole('button', { name: 'Confluence - Remote Code Execution' });
    fireEvent.click(title);
    expect(await screen.findByText('body-text')).toBeTruthy();
    const img = await screen.findByRole('img');
    const src = img.getAttribute('src') ?? '';
    expect(src).toContain('/api/nday/docs/1/asset');
    expect(src).toContain('rel=assets%2Fshot.png');
    expect(src).toContain('token=jwt-test');
    expect(screen.getByRole('note').textContent).toContain('授权');
  });

  it('保存根目录并触发重建索引', async () => {
    render(
      <MemoryRouter>
        <NdayPage />
      </MemoryRouter>,
    );
    const input = (await screen.findByLabelText('Nday 库根目录')) as HTMLInputElement;
    await waitFor(() => expect(input.value).toBe('C:\\lib'));
    fireEvent.change(input, { target: { value: 'C:\\new-lib' } });
    fireEvent.click(screen.getByRole('button', { name: '保存根目录' }));
    await waitFor(() => {
      const call = fetchMock.mock.calls.find(
        ([url, init]) => String(url).includes('/api/nday/settings') && init?.method === 'PUT',
      );
      expect(call).toBeTruthy();
      expect(String(call?.[1]?.body)).toContain('C:\\\\new-lib');
    });
    fireEvent.click(screen.getByRole('button', { name: '重建索引' }));
    await waitFor(() => {
      expect(
        fetchMock.mock.calls.some(
          ([url, init]) => String(url).includes('/api/nday/reindex') && init?.method === 'POST',
        ),
      ).toBe(true);
    });
  });
});
