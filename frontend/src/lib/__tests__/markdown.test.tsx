// @vitest-environment jsdom
import { afterEach, describe, expect, it } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { renderToStaticMarkup } from "react-dom/server";
import { isSafeImgSrc, renderMarkdown, safeHref } from "../markdown";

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

// 终审 C-1(安全):本产品是渗透扫描器,被扫页面内容经 LLM 进入 findings/报告/chat
// 再被渲染——markdown 链接 href 与图片 src 必须过协议白名单,注入链现实。
describe("renderMarkdown(链接/图片协议白名单 C-1)", () => {
  afterEach(cleanup);

  it("safeHref:http/https/mailto 放行,javascript:/data:text/html/vbscript:/相对路径 → null", () => {
    expect(safeHref("https://example.com/a?b=1")).toBe("https://example.com/a?b=1");
    expect(safeHref("http://example.com")).toBe("http://example.com");
    expect(safeHref("mailto:a@b.c")).toBe("mailto:a@b.c");
    expect(safeHref("HTTPS://EXAMPLE.COM")).toBe("HTTPS://EXAMPLE.COM"); // 协议大小写不敏感
    expect(safeHref("javascript:alert(1)")).toBeNull();
    expect(safeHref("JaVaScRiPt:alert(1)")).toBeNull();
    expect(safeHref("vbscript:msgbox(1)")).toBeNull();
    expect(safeHref("data:text/html;base64,PHNjcmlwdD4=")).toBeNull();
    expect(safeHref("file:///etc/passwd")).toBeNull();
    expect(safeHref("/relative/path")).toBeNull();
    expect(safeHref("#anchor")).toBeNull();
  });

  it("[x](javascript:…) 降级为纯文本,不可点击", () => {
    const html = renderToStaticMarkup(<>{renderMarkdown("点我 [x](javascript:alert(1)) 结束")}</>);
    expect(html).not.toContain("<a");
    expect(html).not.toContain("javascript:"); // href 不入 DOM(内联正则在第一个 ) 截断,残余右括号留在正文)
    expect(html).toContain("点我 x"); // 保留链接文字,href 丢弃
  });

  it("[x](https://…) 正常渲染为链接", () => {
    const html = renderToStaticMarkup(<>{renderMarkdown("见 [官网](https://example.com) 说明")}</>);
    expect(html).toContain('<a href="https://example.com"');
    expect(html).toContain(">官网</a>");
  });

  it("[x](mailto:…) 正常渲染为链接", () => {
    const html = renderToStaticMarkup(<>{renderMarkdown("联系 [管理员](mailto:admin@example.com)")}</>);
    expect(html).toContain('<a href="mailto:admin@example.com"');
  });

  it("isSafeImgSrc:http/https/data:image/blob 放行,脚本类/非 image data: 拒绝", () => {
    expect(isSafeImgSrc("https://example.com/a.png")).toBe(true);
    expect(isSafeImgSrc("data:image/png;base64,AAAA")).toBe(true);
    expect(isSafeImgSrc("data:image/svg+xml;base64,AAAA")).toBe(true);
    expect(isSafeImgSrc("blob:https://example.com/uuid")).toBe(true);
    expect(isSafeImgSrc("javascript:alert(1)")).toBe(false);
    expect(isSafeImgSrc("data:text/html;base64,PHNjcmlwdD4=")).toBe(false);
    expect(isSafeImgSrc("vbscript:x")).toBe(false);
  });

  it("![x](data:image/…) 正常渲染为图片", () => {
    const html = renderToStaticMarkup(
      <>{renderMarkdown("![截屏](data:image/png;base64,AAAA)")}</>,
    );
    expect(html).toContain('<img class="md-img" src="data:image/png;base64,AAAA"');
  });

  it("![x](javascript:…) 被拒:不产生 img 元素,降级为拦截占位", () => {
    const html = renderToStaticMarkup(<>{renderMarkdown("![x](javascript:alert(1))")}</>);
    expect(html).not.toContain("<img");
    expect(html).toContain("已拦截");
  });

  it("原始 HTML img 行的 javascript: src 同样被拒(<img> 原始标签路径)", () => {
    const html = renderToStaticMarkup(<>{renderMarkdown('<img src="javascript:alert(1)" alt="x">')}</>);
    expect(html).not.toContain("<img");
    expect(html).toContain("已拦截");
  });
});
