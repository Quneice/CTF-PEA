import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { loadSortPref, saveSortPref } from "../sortPreference";

const store: Record<string, string> = {};

beforeEach(() => {
  for (const k of Object.keys(store)) delete store[k];
  vi.stubGlobal("localStorage", {
    getItem: (k: string) => (k in store ? store[k] : null),
    setItem: (k: string, v: string) => {
      store[k] = v;
    },
    removeItem: (k: string) => {
      delete store[k];
    },
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("sortPreference", () => {
  it("未写入时 loadSortPref 返回 null", () => {
    expect(loadSortPref("findings.sort")).toBeNull();
  });

  it("saveSortPref 写入 JSON,loadSortPref 读回一致", () => {
    saveSortPref("findings.sort", { field: "created", order: "desc" });
    expect(JSON.parse(store["findings.sort"])).toEqual({ field: "created", order: "desc" });
    expect(loadSortPref("findings.sort")).toEqual({ field: "created", order: "desc" });
    saveSortPref("findings.sort", { field: "severity", order: "asc" });
    expect(loadSortPref("findings.sort")).toEqual({ field: "severity", order: "asc" });
  });

  it("不同 key 互不影响", () => {
    saveSortPref("a", { field: "id", order: "asc" });
    saveSortPref("b", { field: "duration", order: "desc" });
    expect(loadSortPref("a")).toEqual({ field: "id", order: "asc" });
    expect(loadSortPref("b")).toEqual({ field: "duration", order: "desc" });
  });

  it("损坏数据(JSON 非法/字段非法)返回 null 且不抛", () => {
    store["bad1"] = "{not json";
    expect(loadSortPref("bad1")).toBeNull();
    store["bad2"] = JSON.stringify({ field: 42, order: "up" });
    expect(loadSortPref("bad2")).toBeNull();
    store["bad3"] = JSON.stringify({ order: "asc" });
    expect(loadSortPref("bad3")).toBeNull();
  });
});
