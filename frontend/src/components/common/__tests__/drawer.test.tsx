// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import Drawer from "../Drawer";

afterEach(() => {
  cleanup();
});

describe("Drawer", () => {
  it("open 时渲染标题与内容", () => {
    render(
      <Drawer open onClose={vi.fn()} title="详情">
        <p>抽屉内容</p>
      </Drawer>,
    );
    expect(screen.getByText("详情")).toBeTruthy();
    expect(screen.getByText("抽屉内容")).toBeTruthy();
  });

  it("open=false 渲染空", () => {
    const { container } = render(
      <Drawer open={false} onClose={vi.fn()}>
        <p>抽屉内容</p>
      </Drawer>,
    );
    expect(container.firstChild).toBeNull();
  });

  it("Esc 关闭回调 onClose", () => {
    const onClose = vi.fn();
    render(
      <Drawer open onClose={onClose}>
        <p>抽屉内容</p>
      </Drawer>,
    );
    fireEvent.keyDown(window, { key: "Escape" });
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("点击遮罩关闭,点击面板不关闭", () => {
    const onClose = vi.fn();
    const { container } = render(
      <Drawer open onClose={onClose}>
        <p>抽屉内容</p>
      </Drawer>,
    );
    const overlay = container.firstElementChild as HTMLElement;
    fireEvent.click(screen.getByText("抽屉内容"));
    expect(onClose).not.toHaveBeenCalled();
    fireEvent.click(overlay);
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("side 控制停靠边:默认 right,left 时面板带 left-0", () => {
    const { container, rerender } = render(
      <Drawer open onClose={vi.fn()} title="详情">
        <p>抽屉内容</p>
      </Drawer>,
    );
    expect((screen.getByRole("dialog").className).includes("right-0")).toBe(true);
    rerender(
      <Drawer open onClose={vi.fn()} side="left" title="详情">
        <p>抽屉内容</p>
      </Drawer>,
    );
    expect((container.firstElementChild as HTMLElement).className.includes("bg-black/50")).toBe(true);
    expect((screen.getByRole("dialog").className).includes("left-0")).toBe(true);
    expect((screen.getByRole("dialog").className).includes("right-0")).toBe(false);
  });
});
