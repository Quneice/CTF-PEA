// @vitest-environment jsdom
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import IntelPage from "../IntelPage";
import { useIntelStore } from "../../stores/useIntelStore";

function jsonResponse(body: unknown): Response {
  return new Response(JSON.stringify(body), { status: 200, headers: { "Content-Type": "application/json" } });
}

const rawItem = {
  id: 1,
  task_id: 7,
  intel_type: "api_key",
  title: "API Key · sk_l***ef",
  value: "sk_live_1234567890abcdef",
  attributes: '{"context":"cfg.apiKey = ..."}',
  source: "traffic_scan",
  source_url: "https://acme.test/app.js",
  confidence: 0.9,
  sensitivity: "high",
  related_asset_id: 3,
  status: "suspected",
  collected_at: "2026-12-13T10:00:00Z",
};

const fetchMock = vi.fn<typeof fetch>();

beforeEach(() => {
  vi.stubGlobal("fetch", fetchMock);
  fetchMock.mockReset();
  useIntelStore.getState().reset();
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("IntelPage", () => {
  it("渲染类型/值，点击行打开详情抽屉", async () => {
    fetchMock.mockImplementation((input) => {
      const url = String(input);
      if (url.includes("/api/intel-scan/state")) {
        return Promise.resolve(jsonResponse({ enabled: true, cursor: 0 }));
      }
      return Promise.resolve(jsonResponse({ items: [rawItem], total: 1, counts: { api_key: 1 } }));
    });
    render(
      <MemoryRouter initialEntries={["/intel"]}>
        <Routes>
          <Route path="/intel" element={<IntelPage />} />
        </Routes>
      </MemoryRouter>,
    );
    const row = await screen.findByText("API Key · sk_l***ef");
    expect(screen.getAllByText("API Key").length).toBeGreaterThan(0);
    expect(screen.getByText("sk_live_1234567890abcdef")).toBeTruthy();
    fireEvent.click(row);
    await waitFor(() => expect(screen.getByText("敏感信息详情")).toBeTruthy());
    expect(screen.getByText("https://acme.test/app.js")).toBeTruthy();
  });
});
