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

const poc = {
  id: 11, doc_id: 1, name: 'Confluence fixture', language: 'python',
  code_path: 'a.py', code_hash: 'abcdef012345', status: 'ready',
  validation: '{"ok":true}', source: 'ai', cve: 'CVE-2022-26134',
  product: 'Confluence', code: '#!/usr/bin/env python3\n# --target\n',
  created_at: '', updated_at: '', run_count: 0,
};

const run = {
  id: 5, poc_id: 11, task_id: 7, target: 'http://127.0.0.1:1',
  status: 'vulnerable', exit_code: 0, evidence: 'fixture evidence',
  stdout: '{}', stderr: '', started_at: '',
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
    if (url.includes('/api/nday/pocs/11/run') && method === 'POST') {
      return Promise.resolve(jsonResponse(200, run));
    }
    if (url.includes('/api/nday/runs')) return Promise.resolve(jsonResponse(200, { items: [run] }));
    if (url.includes('/api/nday/pocs/11')) return Promise.resolve(jsonResponse(200, poc));
    if (url.includes('/api/nday/pocs')) return Promise.resolve(jsonResponse(200, { items: [poc] }));
    return Promise.resolve(jsonResponse(404, { error: 'not found' }));
  });
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  useNdayStore.getState().reset();
  setApiToken(null);
});

describe('Nday POC run', () => {
  it('填写任务/目标后运行并显示证据与历史', async () => {
    render(
      <MemoryRouter>
        <NdayPage />
      </MemoryRouter>,
    );
    fireEvent.click(await screen.findByRole('button', { name: 'POC 库' }));
    fireEvent.click(await screen.findByText('Confluence fixture'));
    expect(await screen.findByLabelText('POC 代码')).toBeTruthy();
    fireEvent.change(screen.getByLabelText('任务 ID'), { target: { value: '7' } });
    fireEvent.change(screen.getByLabelText('运行目标'), { target: { value: 'http://127.0.0.1:1' } });
    fireEvent.click(screen.getByRole('button', { name: '运行 POC' }));
    expect((await screen.findAllByText('存在漏洞')).length).toBeGreaterThan(0);
    expect(screen.getAllByText('fixture evidence').length).toBeGreaterThan(0);
    await waitFor(() => {
      const call = fetchMock.mock.calls.find(
        ([url, init]) => String(url).includes('/api/nday/pocs/11/run') && init?.method === 'POST',
      );
      expect(call).toBeTruthy();
      const body = JSON.parse(String(call?.[1]?.body));
      expect(body).toEqual({ task_id: 7, target: 'http://127.0.0.1:1', timeout_ms: 30000 });
    });
  });

  it('Nuclei POC 详情显示语言并允许运行', async () => {
    const originalLanguage = poc.language;
    const originalCode = poc.code;
    poc.language = 'nuclei';
    poc.code = 'id: ND003_confluence\ninfo:\n  name: x\n  severity: high\nhttp:\n  - raw:\n      - |\n        GET / HTTP/1.1\n        Host: {{Hostname}}\n    matchers:\n      - type: status\n';
    try {
      render(
        <MemoryRouter>
          <NdayPage />
        </MemoryRouter>,
      );
      fireEvent.click(await screen.findByRole('button', { name: 'POC 库' }));
      fireEvent.click(await screen.findByText('Confluence fixture'));
      expect(await screen.findByText(/Nuclei YAML 模板/)).toBeTruthy();
      const runButton = screen.getByRole('button', { name: '运行 POC' }) as HTMLButtonElement;
      expect(runButton.disabled).toBe(false);
      fireEvent.change(screen.getByLabelText('任务 ID'), { target: { value: '7' } });
      fireEvent.change(screen.getByLabelText('运行目标'), { target: { value: 'http://127.0.0.1:1' } });
      fireEvent.click(runButton);
      expect((await screen.findAllByText('存在漏洞')).length).toBeGreaterThan(0);
    } finally {
      poc.language = originalLanguage;
      poc.code = originalCode;
    }
  });
});
