// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import { render, screen } from "@testing-library/react";
import Tabs from "../Tabs";

describe("Tabs", () => {
  it("根元素带 shrink-0:flex 列内容超视口时页签行不得被压缩(资产页页签整行被裁的回归锚点)", () => {
    render(
      <Tabs
        tabs={[
          { key: "company", label: "公司 1" },
          { key: "root_domain", label: "根域名 2" },
        ]}
        active="company"
        onChange={() => undefined}
      />,
    );
    const tablist = screen.getByRole("tablist");
    expect(tablist.className).toContain("shrink-0");
  });
});
