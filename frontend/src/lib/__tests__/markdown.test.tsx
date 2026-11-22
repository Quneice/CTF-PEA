// @vitest-environment jsdom
import { afterEach, describe, expect, it } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { renderToStaticMarkup } from "react-dom/server";
import { renderMarkdown } from "../markdown";

// 移植自 CTF-NET-Pentest 的轻量渲染器在本仓可用的冒烟断言(完整行为以源仓验证为准)。
describe("renderMarkdown(移植)", () => {
  it("标题/加粗/行内代码渲染为对应节点", () => {
    const html = renderToStaticMarkup(<>{renderMarkdown("# 标题\n\n**加粗** 与 `code`")}</>);
    expect(html).toContain("<h1>标题</h1>");
    expect(html).toContain("<strong>加粗</strong>");
    expect(html).toContain("<code>code</code>");
  });

  it("围栏代码块与列表", () => {
    const html = renderToStaticMarkup(<>{renderMarkdown("```\nSELECT 1;\n```\n\n- a\n- b")}</>);
    expect(html).toContain("<pre>");
    expect(html).toContain("SELECT 1;");
    expect(html).toContain("<li>a</li>");
    expect(html).toContain("<li>b</li>");
  });

  it("文本按 React 节点输出(不透传原始 HTML)", () => {
    const html = renderToStaticMarkup(<>{renderMarkdown("<script>alert(1)</script>")}</>);
    expect(html).not.toContain("<script>");
    expect(html).toContain("&lt;script&gt;");
  });
});

// Phase 2 GFM 扩展:表格(无前置竖线)/对齐/删除线/自动链接/裸链接/任务列表。
describe("renderMarkdown(GFM 扩展)", () => {
  afterEach(cleanup);

  it("无前置竖线的表格:表头+分隔行+表体", () => {
    render(<>{renderMarkdown("左 | 右\n--- | ---\na | b")}</>);
    const table = screen.getByRole("table");
    expect(table.querySelectorAll("th")).toHaveLength(2);
    expect(table.querySelectorAll("td")).toHaveLength(2);
    expect(table.textContent).toContain("左");
    expect(table.textContent).toContain("b");
  });

  it("分隔行对齐冒号映射为 th 对齐样式", () => {
    render(<>{renderMarkdown("| 名字 | 值 |\n|:---:|---|\n| a | b |")}</>);
    const ths = screen.getByRole("table").querySelectorAll("th");
    expect(ths).toHaveLength(2);
    expect(ths[0].getAttribute("style")).toContain("center");
    // 无冒号的列不加对齐样式
    expect(ths[1].getAttribute("style")).toBeNull();
  });

  it("表格后的非竖线行不并入表体", () => {
    render(<>{renderMarkdown("h1 | h2\n--- | ---\na | b\n\n普通段落")}</>);
    expect(screen.getByRole("table").querySelectorAll("tr")).toHaveLength(2);
    expect(screen.getByText("普通段落")).toBeTruthy();
  });

  it("删除线渲染为 del", () => {
    const html = renderToStaticMarkup(<>{renderMarkdown("~~作废~~ 保留")}</>);
    expect(html).toContain("<del>作废</del>");
    expect(html).toContain("保留");
  });

  it("自动链接 &lt;https://…&gt; 渲染为链接", () => {
    const html = renderToStaticMarkup(<>{renderMarkdown("见 <https://example.com/a> 说明")}</>);
    expect(html).toContain('<a href="https://example.com/a"');
    expect(html).toContain(">https://example.com/a</a>");
  });

  it("裸链接自动成链,句尾标点不吃进 URL", () => {
    const html = renderToStaticMarkup(
      <>{renderMarkdown("文档在 https://example.com/b。完")}</>,
    );
    expect(html).toContain('<a href="https://example.com/b"');
    expect(html).toContain(">https://example.com/b</a>。完");
  });

  it("任务列表 - [ ] / - [x] 渲染复选框并保留文本", () => {
    render(<>{renderMarkdown("- [ ] 待办事项\n- [x] 已完成事项\n- 普通项")}</>);
    const boxes = screen.getAllByRole("checkbox") as HTMLInputElement[];
    expect(boxes).toHaveLength(2);
    expect(boxes[0].checked).toBe(false);
    expect(boxes[1].checked).toBe(true);
    expect(screen.getByText("待办事项")).toBeTruthy();
    expect(screen.getByText("已完成事项")).toBeTruthy();
    expect(screen.getByText("普通项")).toBeTruthy();
  });
});
