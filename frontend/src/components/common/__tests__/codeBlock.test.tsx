// @vitest-environment jsdom
import { afterEach, describe, expect, it } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import CodeBlock from "../CodeBlock";

afterEach(() => {
  cleanup();
});

describe("CodeBlock", () => {
  it("JSON 输入渲染 pretty 文本与行号列", () => {
    render(<CodeBlock language="json" code={'{"a":1,"b":[2,3]}'} />);
    // JSON.stringify(parsed, null, 2) 的 6 行输出
    expect(screen.getByText(/"a": 1,/)).toBeTruthy();
    expect(screen.getByText(/"b": \[/)).toBeTruthy();
    const gutter = screen.getByTestId("code-gutter");
    // { / "a": 1, / "b": [ / 2, / 3 / ] / } 共 7 行
    expect(gutter.children.length).toBe(7);
    expect(gutter.textContent).toContain("7");
  });

  it("非法 JSON 原样透传不抛错", () => {
    render(<CodeBlock language="json" code="not-json{)" />);
    expect(screen.getByText("not-json{)")).toBeTruthy();
    expect(screen.getByTestId("code-gutter").children.length).toBe(1);
  });

  it("http 按响应状态行分段着色:请求与响应异色", () => {
    const raw = [
      "POST /v1/chat/completions HTTP/1.1",
      "Host: api.example.com",
      "",
      "HTTP/1.1 200 OK",
      "Content-Type: application/json",
    ].join("\n");
    render(<CodeBlock language="http" code={raw} />);
    const reqLine = screen.getByText(/POST \/v1\/chat\/completions/);
    const respLine = screen.getByText(/HTTP\/1\.1 200 OK/);
    expect(reqLine.className).toContain("text-sky-300");
    expect(respLine.className).toContain("text-amber-200");
    expect(reqLine.className).not.toBe(respLine.className);
  });

  it("text 缺省原样渲染;maxHeight 生效(数字补 px)", () => {
    render(<CodeBlock code={"line1\nline2"} maxHeight={120} />);
    expect(screen.getByText("line1")).toBeTruthy();
    expect(screen.getByText("line2")).toBeTruthy();
    expect(screen.getByTestId("code-scroll").style.maxHeight).toBe("120px");
  });
});
