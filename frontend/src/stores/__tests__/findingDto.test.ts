import { describe, expect, it } from "vitest";
import { mapFinding } from "../findingDto";

// 列表行必须保留服务端返回的关联资产(含 IP/端口),否则批量漏洞无法与目标 IP 对应。
describe("mapFinding assets", () => {
  it("保留关联资产的 IP 与端口", () => {
    const row = mapFinding({
      id: "460",
      finding_id: "460",
      vulnclass: "SSRF",
      name: "",
      assets: [
        { id: 6128, type: "service", label: "https://we-cheers.top", ip: "8.145.57.62", port: 443 },
      ],
    });
    expect(row.assets).toEqual([
      { id: "6128", type: "service", label: "https://we-cheers.top", ip: "8.145.57.62", port: 443 },
    ]);
  });
});
