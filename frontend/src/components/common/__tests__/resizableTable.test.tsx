// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import ResizableTable, { defaultMeasureFitWidth } from '../ResizableTable';
import { loadTableWidths, saveTableWidths } from '@/lib/tableWidths';

// node 环境无 localStorage，沿 sortPreference.test.ts 约定 stub 内存实现。
const store: Record<string, string> = {};

beforeEach(() => {
  for (const key of Object.keys(store)) delete store[key];
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => (key in store ? store[key] : null),
    setItem: (key: string, value: string) => {
      store[key] = value;
    },
    removeItem: (key: string) => {
      delete store[key];
    },
  });
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function mockRect(element: Element, left: number, width: number): void {
  Object.defineProperty(element, 'getBoundingClientRect', {
    configurable: true,
    value: () => ({
      left,
      right: left + width,
      top: 0,
      bottom: 20,
      width,
      height: 20,
      x: left,
      y: 0,
      toJSON: () => ({}),
    }),
  });
}

function renderTwoColumnTable(tableId = 't', onDoubleClick?: () => void) {
  const view = render(
    <ResizableTable tableId={tableId} measureFitWidth={() => 300} onDoubleClick={onDoubleClick}>
      <thead>
        <tr>
          <th>A</th>
          <th>B</th>
        </tr>
      </thead>
      <tbody>
        <tr>
          <td>a</td>
          <td>b</td>
        </tr>
      </tbody>
    </ResizableTable>,
  );
  const table = view.container.querySelector('table') as HTMLTableElement;
  const th0 = screen.getByRole('columnheader', { name: 'A' });
  const th1 = screen.getByRole('columnheader', { name: 'B' });
  mockRect(table, 0, 400);
  mockRect(th0, 0, 200);
  mockRect(th1, 200, 200);
  return { view, table, th0, th1 };
}

function colWidths(table: HTMLTableElement): string[] {
  return Array.from(table.querySelectorAll('colgroup col')).map(
    (col) => (col as HTMLElement).style.width,
  );
}

describe('ResizableTable', () => {
  it('初始渲染不改变表格布局', () => {
    const { table } = renderTwoColumnTable();
    expect(table.querySelector('colgroup')).toBeNull();
    expect(table.style.tableLayout).toBe('');
  });

  it('拖拽表头边界调整列宽并持久化', () => {
    const { table, th0 } = renderTwoColumnTable();
    fireEvent.mouseDown(th0, { clientX: 198, button: 0 });
    fireEvent.mouseMove(document, { clientX: 248 });
    fireEvent.mouseUp(document);

    expect(colWidths(table)).toEqual(['62.5%', '37.5%']);
    expect(loadTableWidths('t', 2)).toEqual([0.625, 0.375]);
  });

  it('双击边界按内容自适应', () => {
    const { table, th0 } = renderTwoColumnTable();
    fireEvent.doubleClick(th0, { clientX: 198 });
    expect(colWidths(table)).toEqual(['75%', '25%']);
  });

  it('挂载时恢复持久化列宽', () => {
    saveTableWidths('t2', [0.3, 0.7]);
    const { table } = renderTwoColumnTable('t2');
    expect(colWidths(table)).toEqual(['30%', '70%']);
    expect(table.style.tableLayout).toBe('fixed');
  });

  it('列数变化时丢弃持久化并回到自动布局', () => {
    saveTableWidths('t2', [0.3, 0.7]);
    const { view } = renderTwoColumnTable('t2');
    view.rerender(
      <ResizableTable tableId="t2">
        <thead>
          <tr>
            <th>A</th>
            <th>B</th>
            <th>C</th>
          </tr>
        </thead>
        <tbody />
      </ResizableTable>,
    );
    const table = view.container.querySelector('table') as HTMLTableElement;
    expect(table.querySelector('colgroup')).toBeNull();
    expect(loadTableWidths('t2', 2)).toBeNull();
  });

  it('拖拽中卸载不报错', () => {
    const { view, th0 } = renderTwoColumnTable();
    fireEvent.mouseDown(th0, { clientX: 198, button: 0 });
    view.unmount();
    expect(() => fireEvent.mouseMove(document, { clientX: 248 })).not.toThrow();
  });

  it('无表头时鼠标交互不报错', () => {
    const { container } = render(
      <ResizableTable tableId="empty">
        <tbody>
          <tr>
            <td>only</td>
          </tr>
        </tbody>
      </ResizableTable>,
    );
    const table = container.querySelector('table') as HTMLTableElement;
    expect(() => {
      fireEvent.mouseDown(table, { clientX: 10, button: 0 });
      fireEvent.mouseMove(table, { clientX: 20 });
      fireEvent.doubleClick(table, { clientX: 10 });
    }).not.toThrow();
    expect(table.querySelector('colgroup')).toBeNull();
  });

  it('存在隐藏列（宽度 0）时仍可拖拽激活', () => {
    const view = render(
      <ResizableTable tableId="t4">
        <thead>
          <tr>
            <th>A</th>
            <th>B</th>
            <th>C</th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <td>a</td>
            <td>b</td>
            <td>c</td>
          </tr>
        </tbody>
      </ResizableTable>,
    );
    const table = view.container.querySelector('table') as HTMLTableElement;
    const th0 = screen.getByRole('columnheader', { name: 'A' });
    const th1 = screen.getByRole('columnheader', { name: 'B' });
    const th2 = screen.getByRole('columnheader', { name: 'C' });
    mockRect(table, 0, 400);
    mockRect(th0, 0, 200);
    mockRect(th1, 200, 200);
    mockRect(th2, 400, 0);

    fireEvent.mouseDown(th0, { clientX: 198, button: 0 });
    fireEvent.mouseMove(document, { clientX: 248 });
    fireEvent.mouseUp(document);

    const widths = Array.from(table.querySelectorAll('colgroup col')).map((col) =>
      Number.parseFloat((col as HTMLElement).style.width),
    );
    expect(widths).toHaveLength(3);
    expect(widths[0]).toBeGreaterThan(widths[1]);
    expect(widths.reduce((sum, width) => sum + width, 0)).toBeCloseTo(100, 2);
  });

  it('tableId 变化且新表无持久化时清除旧列宽', () => {
    const { view, th0 } = renderTwoColumnTable('t1');
    fireEvent.mouseDown(th0, { clientX: 198, button: 0 });
    fireEvent.mouseUp(document);
    expect(view.container.querySelector('colgroup')).toBeTruthy();

    view.rerender(
      <ResizableTable tableId="t2">
        <thead>
          <tr>
            <th>A</th>
            <th>B</th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <td>a</td>
            <td>b</td>
          </tr>
        </tbody>
      </ResizableTable>,
    );
    expect(view.container.querySelector('colgroup')).toBeNull();
  });

  it('自适应测量清除单元格 max-width 限制', () => {
    const { table } = renderTwoColumnTable();
    const seen: string[] = [];
    Object.defineProperty(HTMLElement.prototype, 'getBoundingClientRect', {
      configurable: true,
      value: function (this: HTMLElement) {
        seen.push(this.style.maxWidth);
        return {
          left: 0,
          right: 123,
          top: 0,
          bottom: 20,
          width: 123,
          height: 20,
          x: 0,
          y: 0,
          toJSON: () => ({}),
        };
      },
    });
    try {
      defaultMeasureFitWidth(table, 0);
    } finally {
      delete (HTMLElement.prototype as { getBoundingClientRect?: unknown }).getBoundingClientRect;
    }
    expect(seen.length).toBeGreaterThan(0);
    expect(seen.every((value) => value === 'none')).toBe(true);
  });

  it('initialWidths 首帧生效且持久化列宽优先', () => {
    const first = render(
      <ResizableTable tableId="t5" initialWidths={[0.25, 0.75]}>
        <thead>
          <tr>
            <th>A</th>
            <th>B</th>
          </tr>
        </thead>
        <tbody />
      </ResizableTable>,
    );
    expect(colWidths(first.container.querySelector('table') as HTMLTableElement)).toEqual([
      '25%',
      '75%',
    ]);
    first.unmount();

    saveTableWidths('t6', [0.4, 0.6]);
    const second = render(
      <ResizableTable tableId="t6" initialWidths={[0.25, 0.75]}>
        <thead>
          <tr>
            <th>A</th>
            <th>B</th>
          </tr>
        </thead>
        <tbody />
      </ResizableTable>,
    );
    expect(colWidths(second.container.querySelector('table') as HTMLTableElement)).toEqual([
      '40%',
      '60%',
    ]);
  });
});
