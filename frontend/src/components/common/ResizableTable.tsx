import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type MouseEvent as ReactMouseEvent,
  type TableHTMLAttributes,
} from 'react';
import {
  DEFAULT_MIN_COLUMN_WIDTH,
  clearTableWidths,
  loadTableWidths,
  resizeColumn,
  saveTableWidths,
  widthsFromPixels,
} from '@/lib/tableWidths';

const HIT_ZONE_PX = 6;

export interface ResizableTableProps extends TableHTMLAttributes<HTMLTableElement> {
  tableId: string;
  /** 拖拽时单列最小宽度（像素），默认 40。 */
  minColumnWidth?: number;
  /** 首帧初始列宽比例（尚未持久化时使用，内部归一化）。 */
  initialWidths?: number[];
  /** 双击自适应的测量函数；测试可注入替身。 */
  measureFitWidth?: (table: HTMLTableElement, columnIndex: number) => number | null;
}

interface DragState {
  index: number;
  startX: number;
  base: number[];
  tableWidth: number;
}

function headerCells(table: HTMLTableElement | null): HTMLTableCellElement[] {
  const row = table?.tHead?.rows[0];
  if (!row) return [];
  return Array.from(row.cells);
}

/** 离屏克隆表格，测量目标列内容的最大宽度。 */
export function defaultMeasureFitWidth(
  table: HTMLTableElement,
  columnIndex: number,
): number | null {
  const clone = table.cloneNode(true) as HTMLTableElement;
  clone.querySelector('colgroup')?.remove();
  clone.style.position = 'fixed';
  clone.style.left = '-100000px';
  clone.style.top = '0';
  clone.style.visibility = 'hidden';
  clone.style.width = 'auto';
  clone.style.tableLayout = 'auto';
  const cells = Array.from(clone.querySelectorAll<HTMLTableCellElement>('th, td'));
  for (const cell of cells) {
    cell.style.whiteSpace = 'nowrap';
    cell.style.overflow = 'visible';
    cell.style.textOverflow = 'clip';
    cell.style.maxWidth = 'none';
  }
  document.body.appendChild(clone);
  try {
    let max = 0;
    for (const cell of cells) {
      if (cell.cellIndex !== columnIndex || cell.colSpan > 1) continue;
      max = Math.max(max, cell.getBoundingClientRect().width);
    }
    return max > 0 ? max : null;
  } finally {
    clone.remove();
  }
}

export default function ResizableTable({
  tableId,
  minColumnWidth = DEFAULT_MIN_COLUMN_WIDTH,
  initialWidths,
  measureFitWidth = defaultMeasureFitWidth,
  children,
  style,
  onMouseDown,
  onMouseMove,
  onMouseLeave,
  onDoubleClick,
  ...rest
}: ResizableTableProps) {
  const tableRef = useRef<HTMLTableElement>(null);
  const [widths, setWidths] = useState<number[] | null>(null);
  const widthsRef = useRef<number[] | null>(null);
  const dragRef = useRef<DragState | null>(null);
  const cleanupRef = useRef<(() => void) | null>(null);
  const initialWidthsRef = useRef(initialWidths);
  initialWidthsRef.current = initialWidths;
  const initialWidthsKey = initialWidths ? initialWidths.join(',') : '';

  const updateWidths = useCallback((next: number[] | null) => {
    widthsRef.current = next;
    setWidths(next);
  }, []);

  /** 用当前各表头渲染宽度激活固定布局；响应式隐藏列（宽度 0）按最小宽度占位。 */
  const activate = useCallback((): number[] | null => {
    const table = tableRef.current;
    if (!table) return null;
    const cells = headerCells(table);
    if (cells.length === 0) return null;
    let visibleWidth = 0;
    const pixels = cells.map((cell) => {
      const width = cell.getBoundingClientRect().width;
      if (width > 0) visibleWidth += width;
      return width;
    });
    if (visibleWidth <= 0) return null;
    const usable = pixels.map((width) => (width > 0 ? width : Math.max(1, minColumnWidth)));
    const ratios = widthsFromPixels(usable);
    if (!ratios) return null;
    updateWidths(ratios);
    return ratios;
  }, [minColumnWidth, updateWidths]);

  const detach = useCallback(() => {
    cleanupRef.current?.();
    cleanupRef.current = null;
    dragRef.current = null;
  }, []);

  useEffect(() => detach, [detach]);

  // 挂载/切换 tableId 时恢复持久化列宽，否则用 initialWidths 或回到自动布局。
  // layout effect 避免首帧闪动；initialWidthsKey 保证内联数组不触发重复重置。
  useLayoutEffect(() => {
    const count = headerCells(tableRef.current).length;
    if (count === 0) return;
    const stored = loadTableWidths(tableId, count);
    const initial = initialWidthsRef.current;
    const seeded =
      stored ??
      (initial && initial.length === count ? widthsFromPixels(initial) : null);
    if (seeded) {
      updateWidths(seeded);
    } else if (widthsRef.current) {
      updateWidths(null);
    }
  }, [tableId, initialWidthsKey, updateWidths]);

  // 表头列数变化（条件列开关等）时丢弃持久化并回到自动布局。
  useLayoutEffect(() => {
    const count = headerCells(tableRef.current).length;
    const current = widthsRef.current;
    if (count > 0 && current && current.length !== count) {
      clearTableWidths(tableId);
      updateWidths(null);
    }
  });

  const hitIndex = useCallback(
    (event: { target: EventTarget | null; clientX: number }): number | null => {
      const table = tableRef.current;
      if (!table) return null;
      const target = event.target;
      if (!(target instanceof Element)) return null;
      const th = target.closest('th');
      if (!(th instanceof HTMLTableCellElement) || !table.tHead?.contains(th)) return null;
      const rect = th.getBoundingClientRect();
      if (rect.width <= 0) return null;
      if (event.clientX < rect.right - HIT_ZONE_PX || event.clientX > rect.right) return null;
      return th.cellIndex;
    },
    [],
  );

  const handleMouseMove = (event: ReactMouseEvent<HTMLTableElement>) => {
    const table = tableRef.current;
    if (table && !dragRef.current) {
      table.style.cursor = hitIndex(event) === null ? '' : 'col-resize';
    }
    onMouseMove?.(event);
  };

  const handleMouseLeave = (event: ReactMouseEvent<HTMLTableElement>) => {
    if (!dragRef.current && tableRef.current) tableRef.current.style.cursor = '';
    onMouseLeave?.(event);
  };

  const handleMouseDown = (event: ReactMouseEvent<HTMLTableElement>) => {
    if (event.button === 0) {
      const index = hitIndex(event);
      const table = tableRef.current;
      if (index !== null && table) {
        const base = widthsRef.current ?? activate();
        const tableWidth = table.getBoundingClientRect().width;
        if (base && tableWidth > 0) {
          event.preventDefault();
          dragRef.current = { index, startX: event.clientX, base, tableWidth };
          const onDocMove = (moveEvent: MouseEvent) => {
            const drag = dragRef.current;
            if (!drag) return;
            const deltaRatio = (moveEvent.clientX - drag.startX) / drag.tableWidth;
            const minRatio = minColumnWidth / drag.tableWidth;
            updateWidths(resizeColumn(drag.base, drag.index, deltaRatio, minRatio));
          };
          const onDocUp = () => {
            detach();
            if (tableRef.current) tableRef.current.style.cursor = '';
            if (widthsRef.current) saveTableWidths(tableId, widthsRef.current);
          };
          document.addEventListener('mousemove', onDocMove);
          document.addEventListener('mouseup', onDocUp);
          cleanupRef.current = () => {
            document.removeEventListener('mousemove', onDocMove);
            document.removeEventListener('mouseup', onDocUp);
          };
        }
      }
    }
    onMouseDown?.(event);
  };

  const handleDoubleClick = (event: ReactMouseEvent<HTMLTableElement>) => {
    const index = hitIndex(event);
    const table = tableRef.current;
    if (index !== null && table) {
      event.preventDefault();
      const base = widthsRef.current ?? activate();
      const tableWidth = table.getBoundingClientRect().width;
      if (base && tableWidth > 0) {
        const contentWidth = measureFitWidth(table, index);
        if (contentWidth && contentWidth > 0) {
          const delta = contentWidth / tableWidth - base[index];
          const minRatio = minColumnWidth / tableWidth;
          const next = resizeColumn(base, index, delta, minRatio);
          updateWidths(next);
          saveTableWidths(tableId, next);
        }
      }
    }
    onDoubleClick?.(event);
  };

  return (
    <table
      {...rest}
      ref={tableRef}
      style={widths ? { ...style, tableLayout: 'fixed' } : style}
      onMouseDown={handleMouseDown}
      onMouseMove={handleMouseMove}
      onMouseLeave={handleMouseLeave}
      onDoubleClick={handleDoubleClick}
    >
      {widths && (
        <colgroup>
          {widths.map((width, index) => (
            <col key={index} style={{ width: `${width * 100}%` }} />
          ))}
        </colgroup>
      )}
      {children}
    </table>
  );
}
