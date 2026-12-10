// lib/sortPreference.ts — 表格排序偏好的 localStorage 存取(Phase 2 基建)。
// 语义移植 up:web/src/lib/sort-preference.ts(6997a46)的读写部分:JSON 解析、
// 字段白名单校验失败/损坏数据一律回退 null(保留调用方默认排序)。上游是 React hook,
// 桌面版表格组件为受控组件,故降为纯函数存取。

export type SortOrder = "asc" | "desc";

export interface SortPref {
  field: string;
  order: SortOrder;
}

/** 读取排序偏好;无记录或数据损坏(field 非非空字符串 / order 非 asc|desc)返回 null。 */
export function loadSortPref(key: string): SortPref | null {
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<SortPref> | null;
    if (!parsed || typeof parsed.field !== "string" || !parsed.field) return null;
    if (parsed.order !== "asc" && parsed.order !== "desc") return null;
    return { field: parsed.field, order: parsed.order };
  } catch {
    // 解析失败(手改/旧版数据)按无偏好处理
    return null;
  }
}

/** 写入排序偏好;隐私模式等写入失败静默忽略(偏好非关键数据)。 */
export function saveSortPref(key: string, pref: SortPref): void {
  try {
    localStorage.setItem(key, JSON.stringify(pref));
  } catch {
    // 忽略写入失败
  }
}
