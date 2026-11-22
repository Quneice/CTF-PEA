// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import Pagination from "../Pagination";

afterEach(() => {
  cleanup();
});

describe("Pagination", () => {
  it("渲染页码与总数,首页时上一页禁用", () => {
    render(<Pagination page={1} totalPages={5} onPage={vi.fn()} total={42} />);
    expect(screen.getByText("共 42 条")).toBeTruthy();
    expect(screen.getByText("第 1 / 5 页")).toBeTruthy();
    expect(screen.getByRole("button", { name: "上一页" }).hasAttribute("disabled")).toBe(true);
    expect(screen.getByRole("button", { name: "下一页" }).hasAttribute("disabled")).toBe(false);
  });

  it("下一页回调 onPage(page+1)", () => {
    const onPage = vi.fn();
    render(<Pagination page={2} totalPages={5} onPage={onPage} />);
    fireEvent.click(screen.getByRole("button", { name: "下一页" }));
    expect(onPage).toHaveBeenCalledWith(3);
    fireEvent.click(screen.getByRole("button", { name: "上一页" }));
    expect(onPage).toHaveBeenCalledWith(1);
  });

  it("末页时下一页禁用;total 缺省时不渲染总数", () => {
    render(<Pagination page={5} totalPages={5} onPage={vi.fn()} />);
    expect(screen.getByRole("button", { name: "下一页" }).hasAttribute("disabled")).toBe(true);
    expect(screen.queryByText(/共 \d+ 条/)).toBeNull();
  });
});
