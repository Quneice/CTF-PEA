// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import AssetCredentialsPage from "../AssetCredentialsPage";
import { useAssetCredentialsStore } from "@/stores/useAssetCredentialsStore";

const fetchMock = vi.fn<typeof fetch>();

function respond(body: unknown): Response {
  return new Response(JSON.stringify(body), { status: 200, headers: { "Content-Type": "application/json" } });
}

beforeEach(() => {
  vi.stubGlobal("fetch", fetchMock);
  fetchMock.mockReset();
  fetchMock.mockResolvedValue(
    respond([
      {
        id: 7,
        credential_type: "password",
        account: "root",
        domain: "10.0.0.9",
        secret_value: "toor",
        storage_mode: "plaintext",
        status: "valid",
        source: "insert_assets",
      },
      {
        id: 8,
        credential_type: "password",
        account: "admin",
        domain: "vpn.example.test",
        secret_value: "admin-pass",
        storage_mode: "plaintext",
        status: "valid",
        source: "intelligence",
      },
    ]),
  );
  useAssetCredentialsStore.getState().reset();
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("AssetCredentialsPage", () => {
  it("shows plaintext credentials, filters by search and exposes copy", async () => {
    render(<AssetCredentialsPage />);
    expect(await screen.findByText("toor")).toBeTruthy();
    expect(screen.getByText("admin-pass")).toBeTruthy();
    expect(screen.getByLabelText("复制 root 的密钥")).toBeTruthy();

    fireEvent.change(screen.getByLabelText("搜索凭据"), { target: { value: "vpn" } });
    expect(screen.queryByText("toor")).toBeNull();
    expect(screen.getByText("admin-pass")).toBeTruthy();
  });
});
