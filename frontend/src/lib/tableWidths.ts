// 表格列宽：比例归一化、相邻列补偿与 localStorage 持久化。
// 列宽以比例存储（和为 1），组件据此渲染 <colgroup><col style="width: %">。

export const DEFAULT_MIN_COLUMN_WIDTH = 40;

const KEY_PREFIX = 'ctf-pentest.table-widths.';
const VERSION = 1;

export function storageKey(tableId: string): string {
  return `${KEY_PREFIX}${tableId}`;
}

/** 由各列像素宽度换算比例；任一像素无效或总和为 0 时返回 null。 */
export function widthsFromPixels(pixels: number[]): number[] | null {
  if (pixels.length === 0) return null;
  let sum = 0;
  for (const px of pixels) {
    if (!Number.isFinite(px) || px <= 0) return null;
    sum += px;
  }
  if (sum <= 0) return null;
  return pixels.map((px) => px / sum);
}

/**
 * 调整 index 列宽度：目标列加 deltaRatio，相邻列反向补偿。
 * 右邻优先；最后一列由左邻补偿。两列都不得低于 minRatio，
 * deltaRatio 先被钳制到可行区间；单列或无可行区间时返回副本。
 */
export function resizeColumn(
  widths: number[],
  index: number,
  deltaRatio: number,
  minRatio: number,
): number[] {
  const next = [...widths];
  if (index < 0 || index >= widths.length || widths.length < 2) return next;
  if (!Number.isFinite(deltaRatio) || !Number.isFinite(minRatio)) return next;
  const neighbor = index + 1 < widths.length ? index + 1 : index - 1;
  const target = widths[index];
  const other = widths[neighbor];
  const lower = minRatio - target;
  const upper = other - minRatio;
  if (lower > upper) return next;
  const delta = Math.min(Math.max(deltaRatio, lower), upper);
  next[index] = target + delta;
  next[neighbor] = other - delta;
  return next;
}

/** 读取并校验某表格的持久化列宽；列数或数据非法返回 null。 */
export function loadTableWidths(tableId: string, columnCount: number): number[] | null {
  if (!tableId || columnCount <= 0) return null;
  try {
    const raw = localStorage.getItem(storageKey(tableId));
    if (!raw) return null;
    const parsed = JSON.parse(raw) as { version?: number; widths?: unknown };
    if (!parsed || parsed.version !== VERSION || !Array.isArray(parsed.widths)) return null;
    const widths = parsed.widths;
    if (widths.length !== columnCount) return null;
    let sum = 0;
    for (const width of widths) {
      if (typeof width !== 'number' || !Number.isFinite(width) || width <= 0) return null;
      sum += width;
    }
    if (sum < 0.99 || sum > 1.01) return null;
    return widths.map((width) => width / sum);
  } catch {
    return null;
  }
}

export function saveTableWidths(tableId: string, widths: number[]): void {
  if (!tableId) return;
  try {
    localStorage.setItem(storageKey(tableId), JSON.stringify({ version: VERSION, widths }));
  } catch {
    // 存储不可用时静默降级：本次会话内列宽仍生效。
  }
}

export function clearTableWidths(tableId: string): void {
  if (!tableId) return;
  try {
    localStorage.removeItem(storageKey(tableId));
  } catch {
    // 忽略存储异常。
  }
}
