// @vitest-environment jsdom
import { useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import Modal from "../Modal";
import ConfirmDialog from "../ConfirmDialog";
import Drawer from "../Drawer";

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

  // —— 终审 I-3:堆叠弹层 Esc 一次只关一层 ——
  // 用真实关闭流程(onClose 翻 open=false → 层出栈),与生产语义一致。
  it("堆叠两层 Modal:Esc 只关顶层,再 Esc 关次层", () => {
    const closeOuter = vi.fn();
    const closeInner = vi.fn();
    function Harness() {
      const [outer, setOuter] = useState(true);
      const [inner, setInner] = useState(true);
      return (
        <>
          <Modal open={outer} onClose={() => (closeOuter(), setOuter(false))} title="外层">
            <p>外层正文</p>
          </Modal>
          <Modal open={inner} onClose={() => (closeInner(), setInner(false))} title="内层">
            <p>内层正文</p>
          </Modal>
        </>
      );
    }
    render(<Harness />);
    fireEvent.keyDown(window, { key: "Escape" });
    expect(closeInner).toHaveBeenCalledTimes(1);
    expect(closeOuter).not.toHaveBeenCalled();
    fireEvent.keyDown(window, { key: "Escape" });
    expect(closeOuter).toHaveBeenCalledTimes(1);
  });

  it("顶层先被其他途径关闭后,Esc 落到次层", () => {
    const closeOuter = vi.fn();
    const closeInner = vi.fn();
    function Harness() {
      const [outer, setOuter] = useState(true);
      const [inner, setInner] = useState(true);
      return (
        <>
          <Modal open={outer} onClose={() => (closeOuter(), setOuter(false))} title="外层">
            <p>外层正文</p>
          </Modal>
          <Modal open={inner} onClose={() => (closeInner(), setInner(false))} title="内层">
            <p>内层正文</p>
          </Modal>
          <button type="button" onClick={() => setInner(false)}>
            直接关内层
          </button>
        </>
      );
    }
    render(<Harness />);
    fireEvent.click(screen.getByText("直接关内层")); // 非 Esc 途径关掉顶层
    fireEvent.keyDown(window, { key: "Escape" });
    expect(closeInner).not.toHaveBeenCalled(); // 已关闭的层不再响应
    expect(closeOuter).toHaveBeenCalledTimes(1);
  });

  it("Drawer + ConfirmDialog 堆叠:Esc 只关确认框,再 Esc 关抽屉", () => {
    const closeDrawer = vi.fn();
    const cancelDialog = vi.fn();
    function Harness() {
      const [drawer, setDrawer] = useState(true);
      const [dialog, setDialog] = useState(true);
      return (
        <>
          <Drawer open={drawer} onClose={() => (closeDrawer(), setDrawer(false))} title="抽屉">
            <p>抽屉内容</p>
          </Drawer>
          <ConfirmDialog
            open={dialog}
            title="确认删除"
            message="确定要删除吗?"
            onConfirm={vi.fn()}
            onCancel={() => (cancelDialog(), setDialog(false))}
          />
        </>
      );
    }
    render(<Harness />);
    fireEvent.keyDown(window, { key: "Escape" });
    expect(cancelDialog).toHaveBeenCalledTimes(1);
    expect(closeDrawer).not.toHaveBeenCalled();
    fireEvent.keyDown(window, { key: "Escape" });
    expect(closeDrawer).toHaveBeenCalledTimes(1);
  });
});
