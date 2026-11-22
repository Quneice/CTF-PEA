// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import Modal from "../Modal";

afterEach(() => {
  cleanup();
});

describe("Modal", () => {
  it("open 时渲染标题与内容", () => {
    render(
      <Modal open onClose={vi.fn()} title="确认操作">
        <p>正文内容</p>
      </Modal>,
    );
    expect(screen.getByText("确认操作")).toBeTruthy();
    expect(screen.getByText("正文内容")).toBeTruthy();
    expect(screen.getByRole("dialog")).toBeTruthy();
  });

  it("open=false 渲染空", () => {
    const { container } = render(
      <Modal open={false} onClose={vi.fn()} title="确认操作">
        <p>正文内容</p>
      </Modal>,
    );
    expect(container.firstChild).toBeNull();
  });

  it("Esc 关闭回调 onClose", () => {
    const onClose = vi.fn();
    render(
      <Modal open onClose={onClose}>
        <p>正文内容</p>
      </Modal>,
    );
    fireEvent.keyDown(window, { key: "Escape" });
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("点击遮罩关闭,点击卡片内容不关闭", () => {
    const onClose = vi.fn();
    const { container } = render(
      <Modal open onClose={onClose}>
        <p>正文内容</p>
      </Modal>,
    );
    const overlay = container.firstElementChild as HTMLElement;
    fireEvent.click(screen.getByText("正文内容"));
    expect(onClose).not.toHaveBeenCalled();
    fireEvent.click(overlay);
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});
