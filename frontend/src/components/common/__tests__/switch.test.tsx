// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import Switch from "../Switch";

afterEach(() => {
  cleanup();
});

describe("Switch", () => {
  it("aria-checked 反映受控 checked", () => {
    const { rerender } = render(<Switch checked={false} onChange={vi.fn()} />);
    expect(screen.getByRole("switch").getAttribute("aria-checked")).toBe("false");
    rerender(<Switch checked onChange={vi.fn()} />);
    expect(screen.getByRole("switch").getAttribute("aria-checked")).toBe("true");
  });

  it("点击回调 onChange(!checked)", () => {
    const onChange = vi.fn();
    render(<Switch checked={false} onChange={onChange} />);
    fireEvent.click(screen.getByRole("switch"));
    expect(onChange).toHaveBeenCalledTimes(1);
    expect(onChange).toHaveBeenCalledWith(true);
  });

  it("disabled 时不触发回调", () => {
    const onChange = vi.fn();
    render(<Switch checked={false} onChange={onChange} disabled />);
    const el = screen.getByRole("switch");
    expect(el.hasAttribute("disabled")).toBe(true);
    fireEvent.click(el);
    expect(onChange).not.toHaveBeenCalled();
  });
});
