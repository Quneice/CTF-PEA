// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import FindingsTab from '../FindingsTab';
import { useTaskDetailStore, type TaskFinding } from '@/stores/useTaskDetailStore';

// 发现 tab 行内处置状态调整:有独立记录(findingId)的行渲染下拉并可 PATCH;
// 继承行只读;无独立记录的行保持纯文本。

const patchMock = vi.fn();
const pushMock = vi.fn();

vi.mock('@/stores/useFindingDetailStore', () => ({
  useFindingDetailStore: (selector: (s: { patch: typeof patchMock }) => unknown) =>
    selector({ patch: patchMock }),
}));

vi.mock('@/stores/useToastStore', () => ({
  useToastStore: (selector: (s: { push: typeof pushMock }) => unknown) => selector({ push: pushMock }),
}));

function finding(overrides: Partial<TaskFinding>): TaskFinding {
  return {
    id: 'n1',
    findingId: '11',
    vulnclass: 'SQL 注入',
    name: 'UNION 注入',
    severity: 'critical',
    status: 'pending',
    summary: '确认 6 列',
    ts: '2026-11-29T10:00:00Z',
    inherited: false,
    ...overrides,
  };
}

beforeEach(() => {
  patchMock.mockReset().mockResolvedValue({ id: '11', status: 'confirmed' });
  pushMock.mockReset();
  useTaskDetailStore.setState({ findings: [], currentSession: 0 });
});

afterEach(cleanup);

describe('FindingsTab 处置状态调整', () => {
  it('有独立记录的行渲染状态下拉并 PATCH 成功后就地更新', async () => {
    useTaskDetailStore.setState({ findings: [finding({})] });
    render(<FindingsTab />);

    const select = screen.getByLabelText('调整状态 UNION 注入') as HTMLSelectElement;
    expect((select.value)).toBe('pending');

    fireEvent.change(select, { target: { value: 'confirmed' } });

    await vi.waitFor(() => {
      expect(patchMock).toHaveBeenCalledWith('11', { status: 'confirmed' });
    });
    // patch 成功后行内状态就地更新(不再需要重新拉接口)
    await vi.waitFor(() => {
      expect(useTaskDetailStore.getState().findings[0].status).toBe('confirmed');
    });
    expect(pushMock).toHaveBeenCalledWith(expect.stringContaining('已确认'), 'success');
  });

  it('继承行只读:下拉禁用', () => {
    useTaskDetailStore.setState({ findings: [finding({ inherited: true })] });
    render(<FindingsTab />);
    const select = screen.getByLabelText('调整状态 UNION 注入') as HTMLSelectElement;
    expect(select.disabled).toBe(true);
  });

  it('无独立记录的行保持纯文本,无下拉', () => {
    useTaskDetailStore.setState({ findings: [finding({ findingId: '' })] });
    render(<FindingsTab />);
    expect(screen.queryByLabelText('调整状态 UNION 注入')).toBeNull();
    // 纯文本显示中文状态标签
    expect(screen.getByText('待处理')).toBeTruthy();
  });

  it('展示关联资产 IP,便于把漏洞对应到目标', () => {
    useTaskDetailStore.setState({
      findings: [
        finding({
          assets: [{ id: '6128', type: 'service', label: 'https://we-cheers.top', ip: '8.145.57.62', port: 443 }],
        }),
      ],
    });
    render(<FindingsTab />);
    expect(screen.getByText('8.145.57.62:443')).toBeTruthy();
  });

  it('PATCH 失败 → error toast,状态不变', async () => {
    patchMock.mockResolvedValue(null);
    useTaskDetailStore.setState({ findings: [finding({})] });
    render(<FindingsTab />);
    fireEvent.change(screen.getByLabelText('调整状态 UNION 注入'), { target: { value: 'confirmed' } });
    await vi.waitFor(() => {
      expect(pushMock).toHaveBeenCalledWith('状态调整失败', 'error');
    });
    expect(useTaskDetailStore.getState().findings[0].status).toBe('pending');
  });
});
