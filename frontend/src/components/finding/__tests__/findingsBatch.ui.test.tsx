// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import FindingsTable from "../FindingsTable";
import FindingsBatchBar from "../FindingsBatchBar";
import FindingsFilter from "../FindingsFilter";
import type { FindingRow } from "@/stores/useFindingsStore";

afterEach(cleanup);

function row(id: string, extra: Partial<FindingRow> = {}): FindingRow {
  return {
    id,
    findingId: id,
    vulnclass: "sqli",
    name: `漏洞${id}`,
    severity: "high",
    status: "pending",
    summary: "summary",
    taskId: "1",
    ts: "2026-12-10T08:00:00Z",
    ...extra,
  };
}

describe("FindingsTable selection", () => {
  it("selects the current page and toggles one finding", () => {
    const onToggle = vi.fn();
    const onToggleAll = vi.fn();
    render(
      <FindingsTable
        items={[row("1"), row("2")]}
        selection={{ selectedIds: new Set(["1"]), onToggle, onToggleAll }}
      />,
    );
    fireEvent.click(screen.getByLabelText("全选本页漏洞"));
    expect(onToggleAll).toHaveBeenCalledWith(["1", "2"]);
    fireEvent.click(screen.getByLabelText("选择漏洞 漏洞2"));
    expect(onToggle).toHaveBeenCalledWith("2");
  });
});

describe("FindingsTable 长文本", () => {
  it("名称单行省略、摘要最多两行，隐藏超长内容", () => {
    const longName = "很长的漏洞名称".repeat(40);
    const longSummary = "A".repeat(500);
    render(<FindingsTable items={[row("9", { name: longName, summary: longSummary })]} />);

    const nameCell = screen.getByText(longName);
    expect(nameCell.className).toContain("truncate");
    expect(nameCell.getAttribute("title")).toBe(longName);

    const summaryCell = screen.getByText(longSummary);
    expect(summaryCell.className).toContain("line-clamp-2");
    expect(summaryCell.className).toContain("[overflow-wrap:anywhere]");
    expect(summaryCell.getAttribute("title")).toBe(longSummary);

    const nameColumn = nameCell.closest("td");
    expect(nameColumn?.className).toContain("max-w-64");
  });
});

describe("FindingsTable asset linkage", () => {
  it("shows linked asset IPs", () => {
    const item = row("459", {
      assets: [{ id: "6128", type: "service", label: "https://we-cheers.top", ip: "8.145.57.62", port: 443 }],
    });
    render(<FindingsTable items={[item]} />);
    expect(screen.getByText("8.145.57.62:443")).toBeTruthy();
  });
});

describe("FindingsBatchBar", () => {
  it("shows the scope and emits batch status/severity actions", () => {
    const onSelectAllFiltered = vi.fn();
    const onBatchStatus = vi.fn();
    const onBatchSeverity = vi.fn();
    render(
      <FindingsBatchBar
        selectedCount={2}
        total={400}
        onSelectAllFiltered={onSelectAllFiltered}
        onClear={() => {}}
        onBatchStatus={onBatchStatus}
        onBatchSeverity={onBatchSeverity}
      />,
    );
    expect(screen.getByText(/已选 2/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: /全选筛选结果/ }));
    expect(onSelectAllFiltered).toHaveBeenCalled();
    fireEvent.change(screen.getByLabelText("批量修改状态"), { target: { value: "confirmed" } });
    expect(onBatchStatus).toHaveBeenCalledWith("confirmed");
    fireEvent.change(screen.getByLabelText("批量修改严重度"), { target: { value: "critical" } });
    expect(onBatchSeverity).toHaveBeenCalledWith("critical");
  });

  it("disables batch selects until something is selected", () => {
    render(
      <FindingsBatchBar
        selectedCount={0}
        total={10}
        onSelectAllFiltered={() => {}}
        onClear={() => {}}
        onBatchStatus={() => {}}
        onBatchSeverity={() => {}}
      />,
    );
    expect((screen.getByLabelText("批量修改状态") as HTMLSelectElement).disabled).toBe(true);
    expect((screen.getByLabelText("批量修改严重度") as HTMLSelectElement).disabled).toBe(true);
  });
});

describe("FindingsFilter vulnclass", () => {
  it("renders PoC/vulnerability class options and reports changes", () => {
    const onVulnclass = vi.fn();
    render(
      <FindingsFilter
        severity=""
        status=""
        vulnclass=""
        vulnclasses={["sqli", "rce"]}
        query=""
        onSeverity={() => {}}
        onStatus={() => {}}
        onVulnclass={onVulnclass}
        onQuery={() => {}}
        onSearch={() => {}}
      />,
    );
    fireEvent.change(screen.getByLabelText("漏洞类型"), { target: { value: "rce" } });
    expect(onVulnclass).toHaveBeenCalledWith("rce");
  });

  it("renders the company filter and reports the selected company id", () => {
    const onCompany = vi.fn();
    render(
      <FindingsFilter
        severity=""
        status=""
        company={0}
        companies={[{ id: 1, name: "甲公司" }, { id: 2, name: "乙公司" }]}
        query=""
        onSeverity={() => {}}
        onStatus={() => {}}
        onCompany={onCompany}
        onQuery={() => {}}
        onSearch={() => {}}
      />,
    );
    fireEvent.change(screen.getByLabelText("所属公司"), { target: { value: "2" } });
    expect(onCompany).toHaveBeenCalledWith(2);
  });
});
