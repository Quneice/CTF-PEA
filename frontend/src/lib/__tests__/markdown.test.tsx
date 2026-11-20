// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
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
