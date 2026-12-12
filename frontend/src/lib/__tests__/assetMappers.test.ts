import { describe, expect, it } from "vitest";
import { mapAsset, mapAsset360 } from "../assetMappers";

describe("assetMappers v2", () => {
  it("maps hot projection fields and keeps legacy fields", () => {
    const a = mapAsset({
      id: 1,
      type: "ip",
      ip: "10.0.0.1",
      detail_kind: "ip",
      online_status: "online",
      activity_level: "high",
      activity_score: 42.5,
      primary_category_id: 7,
      network_position: "internal",
      privilege_count: 2,
      foothold_count: 1,
      access_path_count: 3,
    });
    expect(a.kind).toBe("ip");
    expect(a.ip).toBe("10.0.0.1");
    expect(a.detailKind).toBe("ip");
    expect(a.onlineStatus).toBe("online");
    expect(a.activityLevel).toBe("high");
    expect(a.activityScore).toBe(42.5);
    expect(a.primaryCategoryId).toBe(7);
    expect(a.networkPosition).toBe("internal");
    expect(a.privilegeCount).toBe(2);
    expect(a.footholdCount).toBe(1);
    expect(a.accessPathCount).toBe(3);
  });

  it("maps the 360 aggregate into camelCase", () => {
    const got = mapAsset360({
      asset: { id: 9, type: "ip", ip: "10.0.0.9", online_status: "online" },
      details: { ip: { asset_id: 9, ip: "10.0.0.9", version: 4 } },
      status: {
        asset_id: 9,
        online_status: "online",
        activity_level: "high",
        activity_score: 80,
        activity_window_days: 30,
        response_time_ms: 5,
        consecutive_failures: 0,
      },
      categories: [
        { id: 2, code: "oa", name: "OA", category_type: "business_system", sort_order: 0, enabled: 1 },
      ],
      dns: [
        { id: 3, asset_id: 9, record_type: "PTR", value: "host.example", priority: 0, ttl: 0, is_current: 1 },
      ],
      tls: [{ id: 4, sha256: "abc", subject: "CN=host", issuer: "CN=CA", san: ["host.example"] }],
      access_paths: [
        { id: 5, task_id: 1, name: "vpn", path_type: "vpn", status: "available", availability: "available" },
      ],
      privileges: [{ id: 6, task_id: 1, account: "root", privilege_level: "root", status: "active" }],
      footholds: [{ id: 7, task_id: 1, mechanism: "cron", name: "persist", status: "active" }],
      intel: [{ id: 8, intel_type: "email", title: "mail", value: "a@example.test" }],
      attack_steps: [{ id: 10, task_id: 1, step_type: "recon", title: "scan", step_no: 0 }],
      relations: [
        { id: 11, src_asset_id: 9, dst_asset_id: 12, relation_type: "hosts", confidence: 1, is_current: 1 },
      ],
    });
    expect(got.asset.id).toBe(9);
    expect(got.details.ip?.ip).toBe("10.0.0.9");
    expect(got.status?.onlineStatus).toBe("online");
    expect(got.categories[0]?.code).toBe("oa");
    expect(got.dns[0]?.recordType).toBe("PTR");
    expect(got.tls[0]?.sha256).toBe("abc");
    expect(got.accessPaths[0]?.name).toBe("vpn");
    expect(got.privileges[0]?.account).toBe("root");
    expect(got.footholds[0]?.mechanism).toBe("cron");
    expect(got.intel[0]?.intelType).toBe("email");
    expect(got.attackSteps[0]?.title).toBe("scan");
    expect(got.relations[0]?.relationType).toBe("hosts");
  });
});
