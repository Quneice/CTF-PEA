import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import AssetStatusBadge from "../AssetStatusBadge";

describe("AssetStatusBadge", () => {
  it("renders distinct text for online/offline/unknown", () => {
    expect(renderToStaticMarkup(<AssetStatusBadge status="online" />)).toContain("在线");
    expect(renderToStaticMarkup(<AssetStatusBadge status="offline" />)).toContain("离线");
    expect(renderToStaticMarkup(<AssetStatusBadge status="unknown" />)).toContain("未知");
    expect(renderToStaticMarkup(<AssetStatusBadge />)).toContain("未知");
  });
});
