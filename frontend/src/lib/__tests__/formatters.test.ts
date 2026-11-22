import { describe, expect, it } from "vitest";
import { formatBytes, formatDate, formatDuration, formatTokens, timeAgo } from "../formatters";

describe("formatters", () => {
  it("formatDate:T→空格并截到秒;空值给 —(Phase 1 惯例)", () => {
    expect(formatDate("2026-01-02T03:04:05+08:00")).toBe("2026-01-02 03:04:05");
    expect(formatDate("2026-01-02T03:04:05")).toBe("2026-01-02 03:04:05");
    expect(formatDate(undefined)).toBe("—");
    expect(formatDate("")).toBe("—");
    expect(formatDate(null)).toBe("—");
  });

  it("formatDuration:ms 压缩为 s / m+s / h+m", () => {
    expect(formatDuration(45_000)).toBe("45s");
    expect(formatDuration(90_000)).toBe("1m30s");
    expect(formatDuration(3_600_000)).toBe("1h00m");
    expect(formatDuration(7_320_000)).toBe("2h02m");
  });

  it("formatBytes:B/KB/MB/GB(1024 进制)", () => {
    expect(formatBytes(0)).toBe("0 B");
    expect(formatBytes(512)).toBe("512 B");
    expect(formatBytes(2048)).toBe("2.0 KB");
    expect(formatBytes(5 * 1024 * 1024)).toBe("5.0 MB");
    expect(formatBytes(3 * 1024 ** 3)).toBe("3.0 GB");
  });

  it("formatTokens:k/M 缩写,小数字原样", () => {
    expect(formatTokens(999)).toBe("999");
    expect(formatTokens(1500)).toBe("1.5k");
    expect(formatTokens(2_500_000)).toBe("2.5M");
  });

  it("timeAgo:秒/分/时/天前;空值给 —;支持 unix 秒数字", () => {
    const now = Date.now();
    expect(timeAgo(new Date(now - 30_000).toISOString())).toBe("30 秒前");
    expect(timeAgo((now - 5 * 60_000) / 1000)).toBe("5 分钟前");
    expect(timeAgo(new Date(now - 3 * 3_600_000).toISOString())).toBe("3 小时前");
    expect(timeAgo(new Date(now - 2 * 86_400_000).toISOString())).toBe("2 天前");
    expect(timeAgo(undefined)).toBe("—");
    expect(timeAgo("")).toBe("—");
  });
});
