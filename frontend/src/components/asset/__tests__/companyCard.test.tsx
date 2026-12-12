// @vitest-environment jsdom
import { afterEach, describe, expect, it } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { fireEvent } from "@testing-library/react";
import { MemoryRouter, Routes, Route, useLocation } from "react-router-dom";
import CompanyCard from "../CompanyCard";
import type { Company } from "@/lib/types";

// 公司卡「漏洞」按钮 → /findings?company=<id>(漏洞页按公司过滤的跳转入口)。

const company: Company = {
  id: 9,
  name: "联动公司",
  assetCount: 3,
  scope: [],
};

function LocationProbe() {
  const loc = useLocation();
  return <div data-testid="loc">{loc.pathname + loc.search}</div>;
}

function renderCard() {
  return render(
    <MemoryRouter initialEntries={["/assets"]}>
      <Routes>
        <Route path="/assets" element={<CompanyCard company={company} onEditScope={() => undefined} onDelete={() => undefined} />} />
        <Route path="/findings" element={<LocationProbe />} />
      </Routes>
    </MemoryRouter>,
  );
}

describe("CompanyCard", () => {
  afterEach(() => cleanup());

  it("漏洞按钮跳到 /findings?company=<id>", () => {
    renderCard();
    fireEvent.click(screen.getByRole("button", { name: /漏洞/ }));
    expect(screen.getByTestId("loc").textContent).toBe("/findings?company=9");
  });
});
