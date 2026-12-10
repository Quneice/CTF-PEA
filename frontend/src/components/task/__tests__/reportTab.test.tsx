// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import ReportTab from '../ReportTab';
import { useTaskReportStore } from '@/stores/useTaskReportStore';

// ReportTab 交互：渲染/重新生成(POST)/生成中提示/下载带 download=1。

const fetchMock = vi.fn<typeof fetch>();
const downloadMock = vi.fn();

vi.mock('@/lib/download', () => ({
  apiDownload: (path: string) => {
    downloadMock(path);
    return Promise.resolve();
  },
}));

function markdownResponse(body: string): Response {
  return new Response(body, { status: 200, headers: { 'Content-Type': 'text/markdown; charset=utf-8' } });
}
function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
}

beforeEach(() => {
  vi.stubGlobal('fetch', fetchMock);
  fetchMock.mockReset();
  downloadMock.mockReset();
  useTaskReportStore.getState().reset();
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  useTaskReportStore.getState().reset();
});

describe('ReportTab', () => {
  it('渲染报告内容并提供复制/下载', async () => {
    fetchMock.mockResolvedValue(markdownResponse('# 渗透测试报告：幸福小区\n\n发现 1 项。'));
    render(<ReportTab taskId="7" />);
    await waitFor(() => expect(screen.getByText(/渗透测试报告：幸福小区/)).toBeTruthy());
    expect(downloadMock).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: '下载 .md' }));
    expect(downloadMock).toHaveBeenCalledWith('/api/report?task=7&download=1');
  });

  it('终态任务显示重新生成并 POST generate', async () => {
    fetchMock
      .mockResolvedValueOnce(markdownResponse('# 旧报告'))
      .mockResolvedValueOnce(jsonResponse(200, { status: 'generating' }))
      .mockResolvedValue(markdownResponse('# 新报告'));
    render(<ReportTab taskId="7" terminal />);
    await waitFor(() => expect(screen.getByText(/旧报告/)).toBeTruthy());
    fireEvent.click(screen.getByRole('button', { name: '重新生成' }));
    await waitFor(() => expect(screen.getByText(/报告生成中/)).toBeTruthy());
    const [url, init] = fetchMock.mock.calls[1];
    expect(String(url)).toBe('/api/tasks/7/report/generate');
    expect((init as RequestInit).method).toBe('POST');
    await waitFor(() => expect(screen.getByText(/新报告/)).toBeTruthy());
  });

  it('非终态任务不显示重新生成按钮', async () => {
    fetchMock.mockResolvedValue(markdownResponse('# 报告'));
    render(<ReportTab taskId="7" />);
    await waitFor(() => expect(screen.getByText(/报告/)).toBeTruthy());
    expect(screen.queryByRole('button', { name: '重新生成' })).toBeNull();
  });
});
