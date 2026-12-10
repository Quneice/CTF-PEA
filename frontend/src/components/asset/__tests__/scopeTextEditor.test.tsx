// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import ScopeTextEditor, { type ScopeSaveResult } from "../ScopeTextEditor";
import type { ScopeRule } from "@/lib/companyScope";

// ScopeTextEditor(components/asset,Task 10 产出、T17 资产库复用):
// - lib/companyScope 逐行归类预览(计数徽章)+ 可疑行提示(keyword 归类)
// - onSave 契约:解析后的规则入参 + {added, failed:[{line,value,reason}]} 返回 → 逐行成败回报
// - onSave 意外 reject(实现方违反契约)→ catch 转为失败行回报,不产生 unhandled rejection

afterEach(() => {
  cleanup();
});

function typeText(text: string) {
  fireEvent.change(screen.getByLabelText("范围规则文本"), { target: { value: text } });
}

function saveButton(): HTMLButtonElement {
  return screen.getByRole("button", { name: /批量导入/ }) as HTMLButtonElement;
}

/** 点击保存并等结果区块出现(成功/失败回报都渲染「保存完成」行)。 */
async function clickSave() {
  fireEvent.click(saveButton());
  await waitFor(() => expect(screen.getByText(/保存完成/)).toBeTruthy());
}

describe("ScopeTextEditor(范围文本编辑器)", () => {
  it("逐行归类预览:计数徽章 + 空文本禁用保存", () => {
    render(<ScopeTextEditor value="" onSave={vi.fn()} />);
    expect(saveButton().disabled).toBe(true);
    typeText("example.com\n10.0.0.0/24\n203.0.113.10\n京ICP备123号\n随便一个词\n");
    expect(screen.getByText(/共 5 条规则/)).toBeTruthy();
    expect(screen.getByText("域名 1")).toBeTruthy();
    expect(screen.getByText("网段 1")).toBeTruthy();
    expect(screen.getByText("IP 1")).toBeTruthy();
    expect(screen.getByText("ICP 1")).toBeTruthy();
    expect(screen.getByText("关键词 1")).toBeTruthy();
    // 可疑行提示:keyword 归类的行带原始行号
    expect(screen.getByText(/第 5 行「随便一个词」不含域名\/IP 形态,将按关键词保存/)).toBeTruthy();
    expect(saveButton().disabled).toBe(false);
    expect(screen.getByRole("button", { name: "批量导入 5 条" })).toBeTruthy();
  });

  it("保存成功:回报成功 N 条,入参为解析后的规则", async () => {
    const onSave = vi.fn().mockResolvedValue({ added: 2, failed: [] } satisfies ScopeSaveResult);
    render(<ScopeTextEditor value="" onSave={onSave} />);
    typeText("example.com\n203.0.113.10");
    await clickSave();
    expect(onSave).toHaveBeenCalledTimes(1);
    const rules = onSave.mock.calls[0][0] as ScopeRule[];
    expect(rules).toEqual([
      { kind: "domain", value: "example.com" },
      { kind: "ip", value: "203.0.113.10" },
    ]);
    expect(screen.getByText(/保存完成:成功 2 条/)).toBeTruthy();
    expect(screen.queryByText(/失败 \d+ 条/)).toBeNull();
    expect(saveButton().disabled).toBe(false);
  });

  it("逐行失败回报:行号 + 值 + 原因,成功失败同显", async () => {
    const onSave = vi.fn().mockResolvedValue({
      added: 1,
      failed: [{ line: 2, value: "???", reason: '第 1 条范围无效: "???" 不是有效的 domain 范围' }],
    } satisfies ScopeSaveResult);
    render(<ScopeTextEditor value="" onSave={onSave} />);
    typeText("example.com\n???");
    await clickSave();
    expect(screen.getByText(/保存完成:成功 1 条,失败 1 条/)).toBeTruthy();
    expect(screen.getByText(/第 2 行「\?\?\?」:/)).toBeTruthy();
    expect(screen.getByText(/第 1 条范围无效/)).toBeTruthy();
  });

  it("onSave 意外 reject → catch 转为失败行回报(无 unhandled rejection),保存键恢复可用", async () => {
    const onSave = vi.fn().mockRejectedValueOnce(new Error("网络中断"));
    render(<ScopeTextEditor value="" onSave={onSave} />);
    typeText("example.com");
    await clickSave();
    expect(screen.getByText(/保存完成:成功 0 条,失败 1 条/)).toBeTruthy();
    expect(screen.getByText(/第 1 行「example.com」:网络中断/)).toBeTruthy();
    expect(saveButton().disabled).toBe(false);
    // 再点一次仍可保存(状态机未被破坏)
    onSave.mockResolvedValueOnce({ added: 1, failed: [] });
    await clickSave();
    expect(screen.getByText(/保存完成:成功 1 条/)).toBeTruthy();
  });

  it("父组件 value 变化(如保存成功后置空)→ 草稿清空并重置回报", () => {
    // 受控同步:value 变化后 textarea 跟随、结果清空
    const { rerender } = render(<ScopeTextEditor value="example.com" onSave={vi.fn()} />);
    expect((screen.getByLabelText("范围规则文本") as HTMLTextAreaElement).value).toBe("example.com");
    rerender(<ScopeTextEditor value="" onSave={vi.fn()} />);
    expect((screen.getByLabelText("范围规则文本") as HTMLTextAreaElement).value).toBe("");
    expect(screen.queryByText(/保存完成/)).toBeNull();
  });

  it("allowEmpty:空文本可保存,onSave 收到 [];缺省(不传)空文本仍禁用——任务域行为不变", async () => {
    // 公司域(T17)语义:空 scope 建公司 / 覆盖清空全部 → 允许 0 条规则保存
    const onSave = vi.fn().mockResolvedValue({ added: 0, failed: [] } satisfies ScopeSaveResult);
    render(<ScopeTextEditor value="" onSave={onSave} allowEmpty />);
    expect(saveButton().disabled).toBe(false);
    expect(screen.getByRole("button", { name: "批量导入" })).toBeTruthy();
    await clickSave();
    expect(onSave).toHaveBeenCalledTimes(1);
    expect(onSave.mock.calls[0][0]).toEqual([]);
    expect(screen.getByText(/保存完成:成功 0 条/)).toBeTruthy();

    // 缺省 allowEmpty=false:空文本依旧禁用保存(向后兼容)
    cleanup();
    render(<ScopeTextEditor value="" onSave={vi.fn()} />);
    expect(saveButton().disabled).toBe(true);
  });
});
