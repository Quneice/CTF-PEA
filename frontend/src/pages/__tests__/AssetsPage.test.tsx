import { describe, expect, it } from "vitest";
import { buildAssetQueryDsl, EMPTY_ASSET_FILTERS, type AssetFilters } from "@/stores/useAssetsStore";

function filters(patch: Partial<AssetFilters>): AssetFilters {
  return { ...EMPTY_ASSET_FILTERS, ...patch };
}

describe("AssetsPage filters", () => {
  it("maps the new status/ops filters into the DSL", () => {
    const dsl = buildAssetQueryDsl("port==443", filters({
      onlineStatus: "online",
      activityLevel: "high",
      categoryId: 7,
      networkPosition: "internal",
      accessPathStatus: "available",
      hasPrivilege: true,
      hasFoothold: true,
    }));
    expect(dsl).toContain("(port==443)");
    expect(dsl).toContain('online_status=="online"');
    expect(dsl).toContain('activity_level=="high"');
    expect(dsl).toContain("category_id==7");
    expect(dsl).toContain('network_position=="internal"');
    expect(dsl).toContain('access_path_status=="available"');
    expect(dsl).toContain("has_privilege==true");
    expect(dsl).toContain("has_foothold==true");
  });

  it("keeps the legacy filters and empty query unchanged", () => {
    expect(buildAssetQueryDsl("", EMPTY_ASSET_FILTERS)).toBe("");
    expect(buildAssetQueryDsl("", filters({ status: "alive", importance: "high" }))).toBe(
      'asset_status="alive" AND importance="high"',
    );
  });
});
