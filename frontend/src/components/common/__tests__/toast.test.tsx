// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render, screen } from "@testing-library/react";
import ToastHost from "../ToastHost";
import { useToastStore } from "@/stores/useToastStore";

beforeEach(() => {
  vi.useFakeTimers();
  useToastStore.setState({ toasts: [] });
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe("Toast", () => {
  it("push 后 ToastHost 渲染,3s 后自动消失", () => {
    render(<ToastHost />);
    act(() => {
      useToastStore.getState().push("保存成功", "success");
    });
    expect(screen.getByText("保存成功")).toBeTruthy();
    expect(screen.getByText("保存成功").closest("[data-kind]")?.getAttribute("data-kind")).toBe("success");

    act(() => {
      vi.advanceTimersByTime(2999);
    });
    expect(screen.getByText("保存成功")).toBeTruthy();
    act(() => {
      vi.advanceTimersByTime(1);
    });
    expect(screen.queryByText("保存成功")).toBeNull();
  });

  it("kind 缺省为 info;多条 toast 共存且各自消失", () => {
    render(<ToastHost />);
    act(() => {
      useToastStore.getState().push("普通提示");
      useToastStore.getState().push("操作失败", "error");
    });
    expect(screen.getByText("普通提示").closest("[data-kind]")?.getAttribute("data-kind")).toBe("info");
    expect(screen.getByText("操作失败").closest("[data-kind]")?.getAttribute("data-kind")).toBe("error");

    act(() => {
      useToastStore.getState().dismiss(useToastStore.getState().toasts[0].id);
    });
    expect(screen.queryByText("普通提示")).toBeNull();
    expect(screen.getByText("操作失败")).toBeTruthy();
  });

  it("无 toast 时渲染空", () => {
    const { container } = render(<ToastHost />);
    expect(container.firstChild).toBeNull();
  });
});
