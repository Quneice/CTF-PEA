// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import EnvPanel from "../EnvPanel";
import type { EnvTool } from "@/stores/useEnvStore";

beforeEach(() => {
  vi.stubGlobal("fetch", vi.fn());
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("EnvPanel 渲染", () => {
  it("found=true 显示路径与版本;found=false 显示未安装与指引", () => {
    const tools: EnvTool[] = [
      { name: "node", found: true, path: "C:\\Program Files\\nodejs\\node.exe", version: "v22.11.0" },
      { name: "npx", found: false, path: "", version: "" },
      { name: "python", found: true, path: "C:\\Python313\\python.exe", version: "Python 3.13.0" },
      { name: "curl", found: false, path: "", version: "" },
    ];
    render(<EnvPanel tools={tools} />);
    // 已安装:名称(展示标签)+版本+路径可见
    expect(screen.getByText("Node.js")).toBeTruthy();
    expect(screen.getByText("v22.11.0")).toBeTruthy();
    expect(screen.getByText(/Program Files/)).toBeTruthy();
    // 未安装:未安装徽章 + 安装指引文案(指引区含官方 URL)
    const badges = screen.getAllByText("未安装");
    expect(badges.length).toBe(2);
    expect(screen.getAllByText(/https:\/\/nodejs\.org/).length).toBeGreaterThanOrEqual(1);
    expect(screen.getAllByText(/https:\/\/curl\.se/).length).toBeGreaterThanOrEqual(1);
    // 不渲染未安装项的空路径/版本
    expect(screen.queryByText("C:\\\\Program Files")).toBeNull();
  });

  it("全部安装时不出现未安装徽章与指引", () => {
    const tools: EnvTool[] = [
      { name: "node", found: true, path: "/usr/bin/node", version: "v20.0.0" },
      { name: "npx", found: true, path: "/usr/bin/npx", version: "10.0.0" },
      { name: "python", found: true, path: "/usr/bin/python3", version: "3.12" },
      { name: "curl", found: true, path: "/usr/bin/curl", version: "8.0" },
    ];
    render(<EnvPanel tools={tools} />);
    expect(screen.queryByText("未安装")).toBeNull();
    expect(screen.queryByText(/https:\/\//)).toBeNull();
  });
});
