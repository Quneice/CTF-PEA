import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  clearTableWidths,
  loadTableWidths,
  resizeColumn,
  saveTableWidths,
  storageKey,
  widthsFromPixels,
} from '../tableWidths';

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
  vi.unstubAllGlobals();
});

describe('widthsFromPixels', () => {
  it('按像素比例归一化', () => {
    expect(widthsFromPixels([100, 300, 100])).toEqual([0.2, 0.6, 0.2]);
  });

  it('无效像素返回 null', () => {
    expect(widthsFromPixels([0, 0])).toBeNull();
    expect(widthsFromPixels([100, -1])).toBeNull();
    expect(widthsFromPixels([])).toBeNull();
  });
});

describe('resizeColumn', () => {
  it('右邻补偿', () => {
    expect(resizeColumn([0.5, 0.5], 0, 0.25, 0.1)).toEqual([0.75, 0.25]);
  });

  it('最后一列由左邻补偿', () => {
    expect(resizeColumn([0.5, 0.5], 1, 0.25, 0.1)).toEqual([0.25, 0.75]);
  });

  it('最小宽度钳制', () => {
    expect(resizeColumn([0.5, 0.5], 0, -0.45, 0.2)).toEqual([0.2, 0.8]);
  });

  it('单列时保持不变', () => {
    expect(resizeColumn([1], 0, 0.25, 0.1)).toEqual([1]);
  });
});

describe('持久化', () => {
  it('保存后可读回', () => {
    saveTableWidths('t', [0.3, 0.7]);
    expect(localStorage.getItem(storageKey('t'))).toBeTruthy();
    expect(loadTableWidths('t', 2)).toEqual([0.3, 0.7]);
  });

  it('列数不一致时丢弃', () => {
    saveTableWidths('t', [0.3, 0.7]);
    expect(loadTableWidths('t', 3)).toBeNull();
  });

  it('损坏数据返回 null', () => {
    localStorage.setItem(storageKey('t'), 'not-json');
    expect(loadTableWidths('t', 2)).toBeNull();
    localStorage.setItem(storageKey('t'), JSON.stringify({ widths: [0.3] }));
    expect(loadTableWidths('t', 2)).toBeNull();
    localStorage.setItem(storageKey('t'), JSON.stringify({ version: 1, widths: [0.3] }));
    expect(loadTableWidths('t', 2)).toBeNull();
  });

  it('清除后返回 null', () => {
    saveTableWidths('t', [0.3, 0.7]);
    clearTableWidths('t');
    expect(loadTableWidths('t', 2)).toBeNull();
  });
});
