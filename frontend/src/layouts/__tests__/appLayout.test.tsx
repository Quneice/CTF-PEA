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

describe('AppLayout 视觉增强(2026-12-04 设计)', () => {
  it('每个导航项渲染专属渐变图标瓦片', () => {
    renderLayout();
    // 抽样断言:各功能项的瓦片使用各自专属渐变(完整类名,无插值)
    const expected: Array<[string, string]> = [
      ['仪表盘', 'from-sky-500'],
      ['对话', 'from-violet-500'],
      ['任务', 'from-amber-500'],
      ['资产', 'from-cyan-500'],
      ['侦察', 'from-emerald-500'],
      ['流量', 'from-indigo-500'],
      ['HTTP 拦截', 'from-orange-500'],
      ['重放器', 'from-fuchsia-500'],
      ['爆破', 'from-rose-500'],
      ['漏洞发现', 'from-red-500'],
      ['Nday 漏洞库', 'from-teal-500'],
      ['工作空间', 'from-blue-500'],
    ];
    for (const [label, gradient] of expected) {
      const link = screen.getByRole('link', { name: label });
      const tile = link.querySelector('[data-accent-tile]');
      expect(tile, `${label} 缺少图标瓦片`).toBeTruthy();
      expect(tile?.className).toContain(gradient);
      expect(tile?.className).toContain('bg-gradient-to-br');
    }
    // 折叠组头
    expect(screen.getByRole('link', { name: '渗透工具' }).querySelector('[data-accent-tile]')?.className).toContain('from-purple-500');
    expect(screen.getByRole('link', { name: '平台管理' }).querySelector('[data-accent-tile]')?.className).toContain('from-slate-500');
  });

  it('14 个导航项渐变色两两不同', () => {
    renderLayout();
    const tiles = Array.from(document.querySelectorAll('[data-accent-tile]'));
    const gradients = tiles.map((t) => t.className);
    expect(gradients.length).toBeGreaterThanOrEqual(14);
    expect(new Set(gradients).size).toBe(gradients.length);
  });

  it('active 导航项使用专属色而非全局 emerald', () => {
    renderLayout('/recon');
    // 侦察专属色 emerald 本身与旧全局色同名,选一个非 emerald 项验证:在 /tasks 下
    cleanup();
    renderLayout('/tasks');
    const activeLink = screen.getByRole('link', { name: '任务' });
    expect(activeLink.className).toContain('text-amber-600');
    expect(activeLink.className).toContain('bg-amber-500/10');
    expect(activeLink.className).not.toContain('text-emerald');
  });
});
