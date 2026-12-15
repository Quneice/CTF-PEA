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

const summary = {
  id: 11, doc_id: 1, name: 'Confluence fixture', language: 'python',
  code_path: 'a.py', code_hash: 'abcdef012345', status: 'ready',
  validation: '{"ok":true}', source: 'ai', cve: 'CVE-2022-26134',
  product: 'Confluence', category: '内容管理系统 CMS', category_code: 'Z200',
  vendor: 'WordPress', vendor_code: 'S1', nd_code: 'ND003_confluence',
  created_at: '', updated_at: '', run_count: 0,
};

const fullPoc = {
  ...summary,
  code: '#!/usr/bin/env python3\n# --target\nprint("x")\n',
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
    if (url.includes('/api/nday/status')) {
      return Promise.resolve(jsonResponse(200, {
        root: 'C:\\lib', docs: 1, pocs: 1, build: { running: false, total: 1, done: 1 },
      }));
    }
    if (url.includes('/api/nday/search')) return Promise.resolve(jsonResponse(200, { total: 0, items: [] }));
    if (url.includes('/api/nday/pocs/11') && method === 'DELETE') {
      return Promise.resolve(new Response(null, { status: 204 }));
    }
    if (url.includes('/api/nday/pocs/11') && method === 'PUT') {
      const body = JSON.parse(String(init?.body ?? '{}'));
      return Promise.resolve(jsonResponse(200, {
        ...fullPoc, name: body.name ?? fullPoc.name, code: body.code ?? fullPoc.code,
        status: body.status ?? fullPoc.status,
        validation: '{"ok":false,"errors":["禁止使用 subprocess"]}',
      }));
    }
    if (url.includes('/api/nday/pocs/11/validate') && method === 'POST') {
      return Promise.resolve(jsonResponse(200, { ok: false, errors: ['禁止使用 subprocess'] }));
    }
    if (url.includes('/api/nday/pocs/export') && method === 'POST') {
      return Promise.resolve(jsonResponse(200, { exported: 1 }));
    }
    if (url.includes('/api/nday/pocs/11')) return Promise.resolve(jsonResponse(200, fullPoc));
    if (url.includes('/api/nday/pocs')) return Promise.resolve(jsonResponse(200, { items: [summary] }));
    return Promise.resolve(jsonResponse(404, { error: 'not found' }));
  });
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  useNdayStore.getState().reset();
  setApiToken(null);
});

describe('Nday POC library', () => {
  it('打开 POC、编辑保存并显示静态校验错误', async () => {
    render(
      <MemoryRouter>
        <NdayPage />
      </MemoryRouter>,
    );
    fireEvent.click(await screen.findByRole('button', { name: 'POC 库' }));
    fireEvent.click(await screen.findByText('Confluence fixture'));
    const code = (await screen.findByLabelText('POC 代码')) as HTMLTextAreaElement;
    await waitFor(() => expect(code.value).toContain('--target'));
    fireEvent.change(code, { target: { value: code.value + '\nimport subprocess\n' } });
    fireEvent.click(screen.getByRole('button', { name: '保存' }));
    await waitFor(() => {
      const call = fetchMock.mock.calls.find(
        ([url, init]) => String(url).includes('/api/nday/pocs/11') && init?.method === 'PUT',
      );
      expect(call).toBeTruthy();
      expect(String(call?.[1]?.body)).toContain('subprocess');
    });
    expect(await screen.findByText('禁止使用 subprocess')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: '重新校验' }));
    expect(await screen.findByText('禁止使用 subprocess')).toBeTruthy();
  });

  it('确认后删除 POC 并关闭详情', async () => {
    const confirmSpy = vi.spyOn(window, 'confirm').mockReturnValue(true);
    render(
      <MemoryRouter>
        <NdayPage />
      </MemoryRouter>,
    );
    fireEvent.click(await screen.findByRole('button', { name: 'POC 库' }));
    fireEvent.click(await screen.findByText('Confluence fixture'));
    await screen.findByLabelText('POC 代码');
    fireEvent.click(screen.getByRole('button', { name: '删除 POC' }));
    await waitFor(() => {
      const call = fetchMock.mock.calls.find(
        ([url, init]) => String(url).includes('/api/nday/pocs/11') && init?.method === 'DELETE',
      );
      expect(call).toBeTruthy();
    });
    expect(confirmSpy).toHaveBeenCalled();
    await waitFor(() => expect(screen.queryByLabelText('POC 代码')).toBeNull());
    confirmSpy.mockRestore();
  });

  it('取消删除时不发请求', async () => {
    const confirmSpy = vi.spyOn(window, 'confirm').mockReturnValue(false);
    render(
      <MemoryRouter>
        <NdayPage />
      </MemoryRouter>,
    );
    fireEvent.click(await screen.findByRole('button', { name: 'POC 库' }));
    fireEvent.click(await screen.findByText('Confluence fixture'));
    await screen.findByLabelText('POC 代码');
    fireEvent.click(screen.getByRole('button', { name: '删除 POC' }));
    expect(
      fetchMock.mock.calls.some(
        ([url, init]) => String(url).includes('/api/nday/pocs/11') && init?.method === 'DELETE',
      ),
    ).toBe(false);
    confirmSpy.mockRestore();
  });

  it('展示分类编号、按语言筛选并导出', async () => {
    const selectDirectory = vi.fn().mockResolvedValue('C:\\export');
    vi.stubGlobal('go', { main: { App: { SelectDirectory: selectDirectory } } });
    render(
      <MemoryRouter>
        <NdayPage />
      </MemoryRouter>,
    );
    fireEvent.click(await screen.findByRole('button', { name: 'POC 库' }));
    expect(await screen.findByText('ND003_confluence')).toBeTruthy();
    expect(screen.getByText('内容管理系统 CMS')).toBeTruthy();
    expect(screen.getByText('WordPress')).toBeTruthy();
    expect(screen.getAllByText('Python').length).toBeGreaterThan(0);

    fireEvent.change(screen.getByLabelText('POC 语言筛选'), { target: { value: 'nuclei' } });
    await waitFor(() => {
      expect(
        fetchMock.mock.calls.some(([url]) => String(url).includes('language=nuclei')),
      ).toBe(true);
    });

    fireEvent.click(screen.getByRole('button', { name: '导出…' }));
    await waitFor(() => {
      const call = fetchMock.mock.calls.find(
        ([url, init]) => String(url).includes('/api/nday/pocs/export') && init?.method === 'POST',
      );
      expect(call).toBeTruthy();
      expect(String(call?.[1]?.body)).toContain('C:\\\\export');
    });
  });
});
