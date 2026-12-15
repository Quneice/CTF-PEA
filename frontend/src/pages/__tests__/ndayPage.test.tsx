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
  nuclei_path: 'C:\\tools\\nuclei.exe',
  nuclei_found: true,
  nuclei_version: 'v3.9.0',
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

const facetsBody = {
  total: 1,
  categories: [
    {
      name: '知识共享WIKI',
      code: 'S12',
      count: 1,
      vendors: [{ name: 'Confluence', code: 'S2', count: 1 }],
    },
  ],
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
    if (url.includes('/api/nday/facets')) return Promise.resolve(jsonResponse(200, facetsBody));
    if (url.includes('/api/nday/reindex')) return Promise.resolve(jsonResponse(202, { started: true }));
    if (url.includes('/generate-poc') && method === 'POST') {
      return Promise.resolve(jsonResponse(202, { generation_id: 9 }));
    }
    if (url.includes('/api/nday/generations/9')) {
      return Promise.resolve(jsonResponse(200, {
        id: 9, doc_id: 1, status: 'eligible', missing: '[]', reason: 'ok',
        poc_id: 11, nuclei_poc_id: 12, created_at: '',
      }));
    }
    if (url.includes('/api/nday/pocs/11')) {
      return Promise.resolve(jsonResponse(200, {
        id: 11, doc_id: 1, name: 'Confluence fixture', language: 'python',
        code_path: 'a.py', code_hash: 'abcdef012345', status: 'ready',
        validation: '{"ok":true}', source: 'ai', cve: 'CVE-2022-26134',
        product: 'Confluence', code: '#!/usr/bin/env python3\n# --target\n',
        created_at: '', updated_at: '', run_count: 0,
      }));
    }
    if (url.includes('/api/nday/pocs')) {
      return Promise.resolve(jsonResponse(200, {
        items: [{
          id: 11, doc_id: 1, name: 'Confluence fixture', language: 'python',
          code_path: 'a.py', code_hash: 'abcdef012345', status: 'ready',
          validation: '{"ok":true}', source: 'ai', cve: 'CVE-2022-26134',
          product: 'Confluence', created_at: '', updated_at: '', run_count: 0,
        }],
      }));
    }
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

/** 分类树：展开分类 → 厂商 → 案例。 */
async function openDocFromTree() {
  fireEvent.click(await screen.findByRole('button', { name: /知识共享WIKI/ }));
  fireEvent.click(await screen.findByRole('button', { name: /Confluence/ }));
  fireEvent.click(
    await screen.findByRole('button', { name: /Confluence - Remote Code Execution/ }),
  );
}

describe('NdayPage', () => {
  it('按分类树打开详情并按 token 加载相对图片', async () => {
    render(
      <MemoryRouter>
        <NdayPage />
      </MemoryRouter>,
    );
    await openDocFromTree();
    expect(await screen.findByText('body-text')).toBeTruthy();
    const img = await screen.findByRole('img');
    const src = img.getAttribute('src') ?? '';
    expect(src).toContain('/api/nday/docs/1/asset');
    expect(src).toContain('rel=assets%2Fshot.png');
    expect(src).toContain('token=jwt-test');
    expect(screen.getByRole('note').textContent).toContain('授权');
  });

  it('搜索时展示扁平结果并打开文档', async () => {
    render(
      <MemoryRouter>
        <NdayPage />
      </MemoryRouter>,
    );
    const input = screen.getByPlaceholderText('搜索 CVE / 产品 / 漏洞关键词');
    fireEvent.change(input, { target: { value: 'Confluence' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    fireEvent.click(
      await screen.findByRole('button', { name: /Confluence - Remote Code Execution/ }),
    );
    expect(await screen.findByText('body-text')).toBeTruthy();
  });

  it('搜索结果标记已生成 POC 的文档', async () => {
    fetchMock.mockImplementation((input) => {
      const url = String(input);
      if (url.includes('/api/nday/status')) return Promise.resolve(jsonResponse(200, statusBody));
      if (url.includes('/api/nday/facets')) return Promise.resolve(jsonResponse(200, facetsBody));
      if (url.includes('/api/nday/search')) {
        return Promise.resolve(jsonResponse(200, {
          total: 1,
          items: [{ ...summary, poc_count: 1, latest_generation_status: 'eligible' }],
        }));
      }
      if (url.includes('/api/nday/docs/1')) return Promise.resolve(jsonResponse(200, doc));
      return Promise.resolve(jsonResponse(404, { error: 'not found' }));
    });
    render(
      <MemoryRouter>
        <NdayPage />
      </MemoryRouter>,
    );
    const input = screen.getByPlaceholderText('搜索 CVE / 产品 / 漏洞关键词');
    fireEvent.change(input, { target: { value: 'Confluence' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(await screen.findByText('已生成')).toBeTruthy();
  });

  it('已生成 POC 的文档禁用再次生成并展示已有 POC', async () => {
    const docWithPoc = {
      ...doc,
      poc_count: 2,
      latest_generation: {
        id: 9, doc_id: 1, status: 'eligible', missing: '[]', reason: 'ok',
        poc_id: 11, nuclei_poc_id: 12, created_at: '',
      },
    };
    fetchMock.mockImplementation((input) => {
      const url = String(input);
      if (url.includes('/api/nday/status')) return Promise.resolve(jsonResponse(200, statusBody));
      if (url.includes('/api/nday/facets')) return Promise.resolve(jsonResponse(200, facetsBody));
      if (url.includes('/api/nday/search')) {
        return Promise.resolve(jsonResponse(200, { total: 1, items: [summary] }));
      }
      if (url.includes('/api/nday/docs/1')) {
        return Promise.resolve(jsonResponse(200, docWithPoc));
      }
      return Promise.resolve(jsonResponse(404, { error: 'not found' }));
    });
    render(
      <MemoryRouter>
        <NdayPage />
      </MemoryRouter>,
    );
    await openDocFromTree();
    expect(await screen.findByText('body-text')).toBeTruthy();
    const button = screen.getByRole('button', { name: '已生成 POC' }) as HTMLButtonElement;
    expect(button.disabled).toBe(true);
    expect(screen.getByText(/如需重新生成/)).toBeTruthy();
    expect(screen.getByRole('button', { name: '查看 Python POC' })).toBeTruthy();
    expect(screen.getByRole('button', { name: '查看 Nuclei POC' })).toBeTruthy();
  });

  it('AI 生成 POC 后可从文档跳到 POC 库', async () => {
    render(
      <MemoryRouter>
        <NdayPage />
      </MemoryRouter>,
    );
    await openDocFromTree();
    expect(await screen.findByText('body-text')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'AI 生成 POC' }));
    expect(await screen.findByText(/已生成 POC.*并通过静态校验/)).toBeTruthy();
    expect(screen.getByRole('button', { name: '查看 Python POC' })).toBeTruthy();
    expect(screen.getByRole('button', { name: '查看 Nuclei POC' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: '查看 Python POC' }));
    expect(await screen.findByText('Confluence fixture')).toBeTruthy();
  });

  it('生成 invalid 且无 POC 时展示错误信息', async () => {
    fetchMock.mockImplementation((input, init) => {
      const url = String(input);
      const method = init?.method ?? 'GET';
      if (url.includes('/api/nday/settings') && method === 'PUT') {
        return Promise.resolve(jsonResponse(200, statusBody));
      }
      if (url.includes('/api/nday/status')) return Promise.resolve(jsonResponse(200, statusBody));
      if (url.includes('/api/nday/facets')) return Promise.resolve(jsonResponse(200, facetsBody));
      if (url.includes('/generate-poc') && method === 'POST') {
        return Promise.resolve(jsonResponse(202, { generation_id: 9 }));
      }
      if (url.includes('/api/nday/generations/9')) {
        return Promise.resolve(jsonResponse(200, {
          id: 9, doc_id: 1, status: 'invalid', missing: '[]', reason: '',
          error: 'Python 未生成；Nuclei YAML 未生成', created_at: '',
        }));
      }
      if (url.includes('/api/nday/docs/1')) return Promise.resolve(jsonResponse(200, doc));
      if (url.includes('/api/nday/search')) {
        return Promise.resolve(jsonResponse(200, { total: 1, items: [summary] }));
      }
      return Promise.resolve(jsonResponse(404, { error: 'not found' }));
    });
    render(
      <MemoryRouter>
        <NdayPage />
      </MemoryRouter>,
    );
    await openDocFromTree();
    expect(await screen.findByText('body-text')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'AI 生成 POC' }));
    expect(await screen.findByText('Python 未生成；Nuclei YAML 未生成')).toBeTruthy();
  });

  it('通过系统目录选择器选择根目录', async () => {
    const selectDirectory = vi.fn().mockResolvedValue('C:\\new-lib');
    vi.stubGlobal('go', { main: { App: { SelectDirectory: selectDirectory } } });
    render(
      <MemoryRouter>
        <NdayPage />
      </MemoryRouter>,
    );
    const input = (await screen.findByLabelText('Nday 库根目录')) as HTMLInputElement;
    await waitFor(() => expect(input.value).toBe('C:\\lib'));
    await waitFor(() => expect(input.readOnly).toBe(true));
    fireEvent.click(screen.getByRole('button', { name: '选择目录' }));
    await waitFor(() => expect(input.value).toBe('C:\\new-lib'));
    expect(selectDirectory).toHaveBeenCalledWith('选择 Nday 漏洞库根目录', 'C:\\lib');
    await waitFor(() => {
      const call = fetchMock.mock.calls.find(
        ([url, init]) => String(url).includes('/api/nday/settings') && init?.method === 'PUT',
      );
      expect(call).toBeTruthy();
      expect(String(call?.[1]?.body)).toContain('C:\\\\new-lib');
    });
  });

  it('首次打开自动套用检测到的默认根目录', async () => {
    fetchMock.mockImplementation((input, init) => {
      const url = String(input);
      const method = init?.method ?? 'GET';
      if (url.includes('/api/nday/settings') && method === 'PUT') {
        return Promise.resolve(jsonResponse(200, { ...statusBody, root: 'C:\\default-lib' }));
      }
      if (url.includes('/api/nday/status')) {
        return Promise.resolve(jsonResponse(200, { ...statusBody, root: '', default_root: 'C:\\default-lib' }));
      }
      if (url.includes('/api/nday/search')) {
        return Promise.resolve(jsonResponse(200, { total: 0, items: [] }));
      }
      return Promise.resolve(jsonResponse(404, { error: 'not found' }));
    });
    render(
      <MemoryRouter>
        <NdayPage />
      </MemoryRouter>,
    );
    await waitFor(() => {
      const call = fetchMock.mock.calls.find(
        ([url, init]) => String(url).includes('/api/nday/settings') && init?.method === 'PUT',
      );
      expect(call).toBeTruthy();
      expect(String(call?.[1]?.body)).toContain('C:\\\\default-lib');
    });
  });

  it('展示 nuclei 检测状态并保存 nuclei 路径', async () => {
    render(
      <MemoryRouter>
        <NdayPage />
      </MemoryRouter>,
    );
    expect(await screen.findByText(/Nuclei：v3\.9\.0/)).toBeTruthy();
    const input = (await screen.findByLabelText('Nuclei 可执行文件路径')) as HTMLInputElement;
    await waitFor(() => expect(input.value).toBe('C:\\tools\\nuclei.exe'));
    fireEvent.change(input, { target: { value: 'D:\\bin\\nuclei.exe' } });
    fireEvent.click(screen.getByRole('button', { name: '保存设置' }));
    await waitFor(() => {
      const call = fetchMock.mock.calls.find(
        ([url, init]) => String(url).includes('/api/nday/settings') && init?.method === 'PUT',
      );
      expect(call).toBeTruthy();
      const body = String(call?.[1]?.body);
      expect(body).toContain('nuclei_path');
      expect(body).toContain('D:\\\\bin\\\\nuclei.exe');
    });
  });

  it('通过系统文件选择器选择 nuclei', async () => {
    const selectFile = vi.fn().mockResolvedValue('C:\\picked\\nuclei.exe');
    vi.stubGlobal('go', { main: { App: { SelectFile: selectFile } } });
    render(
      <MemoryRouter>
        <NdayPage />
      </MemoryRouter>,
    );
    const input = (await screen.findByLabelText('Nuclei 可执行文件路径')) as HTMLInputElement;
    await waitFor(() => expect(input.value).toBe('C:\\tools\\nuclei.exe'));
    fireEvent.click(screen.getByRole('button', { name: '选择文件' }));
    await waitFor(() => expect(input.value).toBe('C:\\picked\\nuclei.exe'));
    expect(selectFile).toHaveBeenCalledWith('选择 nuclei 可执行文件', 'C:\\tools\\nuclei.exe');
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
    fireEvent.click(screen.getByRole('button', { name: '保存设置' }));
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
