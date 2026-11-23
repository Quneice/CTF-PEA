// @vitest-environment jsdom
// escStack.test.ts — 弹层 Esc 层栈(终审 I-3)单元:后入栈者响应 Esc,出栈后回落到次层,
// 空栈时 keydown 无副作用。Modal/Drawer 的堆叠行为见 modal.test.tsx 集成用例。
import { describe, expect, it, vi } from "vitest";
import { pushEscLayer } from "../escStack";

function pressEsc() {
  window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
}

describe("escStack(弹层 Esc 层栈)", () => {
  it("两层:Esc 只回调栈顶;release 顶层后 Esc 落到次层;空栈后无副作用", () => {
    const bottom = vi.fn();
    const top = vi.fn();
    const releaseBottom = pushEscLayer(bottom);
    const releaseTop = pushEscLayer(top);

    pressEsc();
    expect(top).toHaveBeenCalledTimes(1);
    expect(bottom).not.toHaveBeenCalled();

    releaseTop();
    pressEsc();
    expect(bottom).toHaveBeenCalledTimes(1);

    releaseBottom();
    pressEsc(); // 空栈:无人响应,不抛错
    expect(bottom).toHaveBeenCalledTimes(1);
    expect(top).toHaveBeenCalledTimes(1);
  });

  it("release 中间层后,最后入栈者仍是栈顶(乱序释放)", () => {
    const a = vi.fn();
    const b = vi.fn();
    const c = vi.fn();
    const releaseA = pushEscLayer(a);
    const releaseB = pushEscLayer(b);
    const releaseC = pushEscLayer(c);

    releaseB(); // 释放中层
    pressEsc();
    expect(c).toHaveBeenCalledTimes(1);
    expect(a).not.toHaveBeenCalled();
    expect(b).not.toHaveBeenCalled();

    releaseA();
    releaseC();
  });

  it("重复 release 幂等(不误删其他层)", () => {
    const a = vi.fn();
    const b = vi.fn();
    const releaseA = pushEscLayer(a);
    const releaseB = pushEscLayer(b);
    releaseA();
    releaseA(); // 二次释放:栈里只剩 b
    pressEsc();
    expect(b).toHaveBeenCalledTimes(1);
    releaseB();
  });
});
