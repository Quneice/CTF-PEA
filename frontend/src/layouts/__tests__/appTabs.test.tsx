// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { Link, MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import AppTabs from '../AppTabs';
import { usePageTabsStore } from '@/stores/usePageTabsStore';
import { usePentestToolsStore } from '@/stores/usePentestToolsStore';

function Page() {
  const location = useLocation();
  return (
    <div>
      <p data-testid="location">{location.pathname}</p>
      <Link to="/chat">去对话</Link>
      <Link to="/tools">去工具</Link>
    </div>
  );
}

function renderAt(path: string) {
  return render(
    <MemoryRouter initialEntries={[path]}>
      <AppTabs />
      <Routes>
        <Route path="*" element={<Page />} />
      </Routes>
    </MemoryRouter>,
  );
}

beforeEach(() => {
  usePageTabsStore.getState().reset();
  usePentestToolsStore.getState().reset();
});

afterEach(() => {
  cleanup();
  usePageTabsStore.getState().reset();
  usePentestToolsStore.getState().reset();
});

describe('AppTabs', () => {
  it('在任意页面之间建立标签并快速切换', async () => {
    renderAt('/chat');
    expect(await screen.findByRole('button', { name: '对话' })).toBeTruthy();
    expect(screen.getByRole('button', { name: '对话' }).getAttribute('aria-current')).toBe('page');

    fireEvent.click(screen.getByText('去工具'));
    expect(await screen.findByRole('button', { name: '工具' })).toBeTruthy();
    expect(screen.getByRole('button', { name: '工具' }).getAttribute('aria-current')).toBe('page');
    expect(screen.getByRole('button', { name: '对话' })).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: '对话' }));
    expect((await screen.findByTestId('location')).textContent).toBe('/chat');
    expect(screen.getByRole('button', { name: '对话' }).getAttribute('aria-current')).toBe('page');
  });

  it('关闭当前标签后回落到相邻标签', async () => {
    renderAt('/chat');
    fireEvent.click(await screen.findByText('去工具'));
    await screen.findByRole('button', { name: '工具' });

    fireEvent.click(screen.getByRole('button', { name: '关闭 工具' }));
    expect((await screen.findByTestId('location')).textContent).toBe('/chat');
    expect(screen.getByRole('button', { name: '对话' }).getAttribute('aria-current')).toBe('page');
    expect(screen.queryByRole('button', { name: '工具' })).toBeNull();
  });
});
