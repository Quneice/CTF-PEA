// @vitest-environment jsdom
import { afterEach, describe, expect, it } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import GradientEdge from "../GradientEdge";

// 渐变顶边(2026-12-04 设计):负边距贴卡片顶边的 1px 高渐变条,
// 类名字面量传入(Tailwind JIT 不支持插值)。
afterEach(() => cleanup());

describe("GradientEdge", () => {
  it("渲染渐变条:负边距贴顶 + h-1 + 渐变类", () => {
    render(<GradientEdge className="from-emerald-500 to-teal-600" />);
    const bar = screen.getByTestId("gradient-edge");
    expect(bar.className).toContain("-mx-4");
    expect(bar.className).toContain("-mt-4");
    expect(bar.className).toContain("h-1");
    expect(bar.className).toContain("bg-gradient-to-r");
    expect(bar.className).toContain("from-emerald-500");
    expect(bar.className).toContain("to-teal-600");
  });

  it("不同 accent 透传不同类名", () => {
    render(<GradientEdge className="from-red-500 to-rose-600" />);
    expect(screen.getByTestId("gradient-edge").className).toContain("from-red-500");
    cleanup();
    render(<GradientEdge className="from-indigo-500 to-sky-600" />);
    expect(screen.getByTestId("gradient-edge").className).toContain("from-indigo-500");
  });
});
