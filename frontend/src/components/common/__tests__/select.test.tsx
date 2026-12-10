// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import Select from "../Select";

const OPTIONS = [
  { value: "a", label: "选项 A" },
  { value: "b", label: "选项 B" },
];

afterEach(() => {
  cleanup();
});

describe("Select", () => {
  it("渲染全部选项并受控显示当前值", () => {
    const { rerender } = render(<Select value="a" onChange={vi.fn()} options={OPTIONS} />);
    expect(screen.getByRole("combobox")).toBeTruthy();
    expect((screen.getByRole("combobox") as HTMLSelectElement).value).toBe("a");
    expect(screen.getByText("选项 A")).toBeTruthy();
    expect(screen.getByText("选项 B")).toBeTruthy();
    // 受控:父组件改 value 后 DOM 跟随
    rerender(<Select value="b" onChange={vi.fn()} options={OPTIONS} />);
    expect((screen.getByRole("combobox") as HTMLSelectElement).value).toBe("b");
  });

  it("change 回调 onChange(新值)", () => {
    const onChange = vi.fn();
    render(<Select value="a" onChange={onChange} options={OPTIONS} />);
    fireEvent.change(screen.getByRole("combobox"), { target: { value: "b" } });
    expect(onChange).toHaveBeenCalledTimes(1);
    expect(onChange).toHaveBeenCalledWith("b");
  });

  it("提供 placeholder 时渲染空值占位选项", () => {
    render(<Select value="" onChange={vi.fn()} options={OPTIONS} placeholder="请选择" />);
    expect(screen.getByText("请选择")).toBeTruthy();
    expect((screen.getByRole("combobox") as HTMLSelectElement).value).toBe("");
  });
});
