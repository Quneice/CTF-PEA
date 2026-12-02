// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import AppLayout from '../AppLayout';
import { useAuthStore } from '@/stores/useAuthStore';
import { usePageTabsStore } from '@/stores/usePageTabsStore';
import { usePentestToolsStore } from '@/stores/usePentestToolsStore';
import { useUiStore } from '@/stores/useUiStore';

function renderLayout(path = '/dashboard') {
  return render(
    <MemoryRouter initialEntries={[path]}>
      <AppLayout />
    </MemoryRouter>,
  );
}

beforeEach(() => {
  useAuthStore.setState({ status: 'ready' });
  useUiStore.getState().reset();
  usePageTabsStore.getState().reset();
  usePentestToolsStore.getState().reset();
});

afterEach(() => {
  cleanup();
  useUiStore.getState().reset();
  usePageTabsStore.getState().reset();
  usePentestToolsStore.getState().reset();
});

describe('AppLayout 导航分组', () => {
  it('核心解题入口保持平铺', () => {
    renderLayout();
    for (const label of ['仪表盘', '对话', '任务', '漏洞发现', 'Nday 漏洞库', '工作空间']) {
      expect(screen.getByRole('link', { name: label })).toBeTruthy();
    }
  });

  it('渗透工具分类默认展开为侧栏子项', () => {
    renderLayout();
    expect(screen.getByRole('link', { name: '信息收集' }).getAttribute('href')).toBe(
      '/pentest-tools?category=pentest.recon',
    );
    expect(screen.getByRole('link', { name: 'Web 测试' }).getAttribute('href')).toBe(
      '/pentest-tools?category=pentest.web',
    );
    expect(screen.getByRole('link', { name: '漏洞利用' }).getAttribute('href')).toBe(
      '/pentest-tools?category=pentest.exploit',
    );
  });

  it('平台管理默认收起，展开后承载系统页', () => {
    renderLayout();
    expect(screen.queryByRole('link', { name: 'Agents' })).toBeNull();
    expect(screen.queryByRole('link', { name: '通知' })).toBeNull();
    expect(screen.queryByRole('link', { name: '日志' })).toBeNull();
    expect(screen.queryByRole('link', { name: '技能' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: '展开平台管理' }));
    expect(screen.getByRole('link', { name: 'Agents' })).toBeTruthy();
    expect(screen.getByRole('link', { name: '通知' })).toBeTruthy();
    expect(screen.getByRole('link', { name: '日志' })).toBeTruthy();
    expect(screen.getByRole('link', { name: '技能' })).toBeTruthy();
    expect(screen.getByRole('link', { name: 'MCP' })).toBeTruthy();
  });

  it('平台管理可再次收起', () => {
    renderLayout();
    fireEvent.click(screen.getByRole('button', { name: '展开平台管理' }));
    expect(screen.getByRole('link', { name: 'Agents' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: '收起平台管理' }));
    expect(screen.queryByRole('link', { name: 'Agents' })).toBeNull();
  });

  it('渗透工具组可收起并保留目录入口', () => {
    renderLayout();
    fireEvent.click(screen.getByRole('button', { name: '收起渗透工具' }));
    expect(screen.queryByRole('link', { name: '信息收集' })).toBeNull();
    expect(screen.getByRole('link', { name: '渗透工具' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: '展开渗透工具' }));
    expect(screen.getByRole('link', { name: '信息收集' })).toBeTruthy();
  });
});
