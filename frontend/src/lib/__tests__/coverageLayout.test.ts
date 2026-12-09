import { describe, expect, it } from "vitest";
import {
  assignZonePositions,
  computeZone,
  databaseEngine,
  defaultCollapsed,
  foldKeyOfGroup,
  groupAndCollapse,
  groupKeyOf,
  isCoverageKind,
  isDatabase,
  ZONE_X,
  type FoldLayoutNode,
  type LayoutNode,
} from "../coverageLayout";
import type { CoverageGraphNode } from "../types";

// server 契约(db/task_scope.go CoverageGraphNode/CoverageGraphEdge + coverageZone,已 grep 核实):
// - 节点 kind 七值 company|root_domain|subdomain|ip|service|app|endpoint;
//   zone/zone_reason 是后端按真实地址/资产证据算出的权威分区,前端无 zone 时才按 kind 回退
// - 边是 child→parent 包含关系(endpoint→service→subdomain/ip→root_domain→company,app→company)

function n(overrides: Partial<CoverageGraphNode> & { key: string; kind: CoverageGraphNode["kind"] }): CoverageGraphNode {
  return { label: overrides.key, tested: false, inScope: true, ...overrides };
}

const COMPANY = n({ key: "c:1", kind: "company", label: "ACME", tested: true });
const ROOT = n({ key: "r:example.com", kind: "root_domain", label: "example.com" });
const SUB1 = n({ key: "a:1", kind: "subdomain", label: "www.example.com", tested: true });
const SUB2 = n({ key: "a:2", kind: "subdomain", label: "api.example.com" });
const EP = n({ key: "a:3", kind: "endpoint", label: "/admin" });

const TREE = [COMPANY, ROOT, SUB1, SUB2];
const TREE_EDGES = [
  { src: ROOT.key, dst: COMPANY.key },
  { src: SUB1.key, dst: ROOT.key },
  { src: SUB2.key, dst: ROOT.key },
];

function keys(nodes: LayoutNode[]): string[] {
  return nodes.map((x) => x.key);
}

describe("groupAndCollapse(kind 分组折叠)", () => {
  it("全展开(collapsed 空):节点/边原样还原,无折叠节点", () => {
    const { layoutNodes, layoutEdges } = groupAndCollapse(TREE, TREE_EDGES, new Set());
    expect(layoutNodes.filter((x) => !x.fold).map((x) => x.key)).toEqual(TREE.map((x) => x.key));
    expect(layoutNodes.some((x) => x.fold)).toBe(false);
    expect(layoutEdges).toEqual(TREE_EDGES);
  });

  it("折叠 subdomain 组:子节点隐藏、产出折叠节点、孩子→父的边并入为折叠→父", () => {
    const gk = groupKeyOf(ROOT.key, "subdomain");
    const { layoutNodes, layoutEdges } = groupAndCollapse(TREE, TREE_EDGES, new Set([gk]));
    expect(keys(layoutNodes)).toEqual([COMPANY.key, ROOT.key, foldKeyOfGroup(gk)]);
    const fold = layoutNodes.find((x): x is FoldLayoutNode => x.fold);
    expect(fold).toBeDefined();
    expect(fold?.parentKey).toBe(ROOT.key);
    expect(fold?.kind).toBe("subdomain");
    expect(fold?.hidden.map((x) => x.key)).toEqual([SUB1.key, SUB2.key]);
    // 孩子→父的包含边并入:两条 a:*→r: 变成一条 fold→r:(去重),根→公司保留
    expect(layoutEdges).toEqual([
      { src: ROOT.key, dst: COMPANY.key },
      { src: foldKeyOfGroup(gk), dst: ROOT.key },
    ]);
    // 折叠后不得残留指向隐藏节点的边
    const hidden = new Set(fold?.hidden.map((x) => x.key));
    for (const e of layoutEdges) {
      expect(hidden.has(e.src)).toBe(false);
      expect(hidden.has(e.dst)).toBe(false);
    }
  });

  it("级联折叠:孙代随子代隐藏;跨组边并入折叠节点;组内边消失", () => {
    const nodes = [...TREE, EP];
    const edges = [...TREE_EDGES, { src: EP.key, dst: SUB1.key }, { src: EP.key, dst: COMPANY.key }];
    const gk = groupKeyOf(ROOT.key, "subdomain");
    const { layoutNodes, layoutEdges } = groupAndCollapse(nodes, edges, new Set([gk]));
    const fold = layoutNodes.find((x): x is FoldLayoutNode => x.fold);
    // 级联:孙代 endpoint 一并藏进同一折叠节点(已测在前,再按 label)
    expect(fold?.hidden.map((x) => x.key)).toEqual([SUB1.key, EP.key, SUB2.key]);
    // a:3→a:1 两端同折叠 → 消失;a:3→c:1 跨组 → 并入为 fold→c:1
    expect(layoutEdges).toContainEqual({ src: foldKeyOfGroup(gk), dst: COMPANY.key });
    expect(layoutEdges.some((e) => e.src === EP.key || e.dst === EP.key)).toBe(false);
    expect(layoutEdges.filter((e) => e.src === foldKeyOfGroup(gk) && e.dst === ROOT.key)).toHaveLength(1);
  });

  it("展开还原:折叠后再展开(组键移出 collapsed),与从未折叠的输出一致(roundtrip)", () => {
    const gk = groupKeyOf(ROOT.key, "subdomain");
    const collapsedResult = groupAndCollapse(TREE, TREE_EDGES, new Set([gk]));
    // 从折叠结果里读回组键(组件「展开此组」要先知道组键)
    const groupKeys = collapsedResult.layoutNodes.filter((x) => x.fold).map((x) => x.groupKey);
    expect(groupKeys).toEqual([gk]);
    // 展开 = 该组键不再出现在 collapsed 里(全展开即空集合)
    const restored = groupAndCollapse(TREE, TREE_EDGES, new Set<string>());
    expect(restored).toEqual(groupAndCollapse(TREE, TREE_EDGES, new Set()));
    expect(restored.layoutEdges).toEqual(TREE_EDGES);
  });

  it("同一父下不同 kind 分组独立折叠;边端点越界的边丢弃", () => {
    const APP = n({ key: "a:9", kind: "app", label: "后台管理" });
    const nodes = [...TREE, APP];
    const edges = [...TREE_EDGES, { src: APP.key, dst: ROOT.key }, { src: "ghost", dst: ROOT.key }];
    const gkSub = groupKeyOf(ROOT.key, "subdomain");
    const { layoutNodes, layoutEdges } = groupAndCollapse(nodes, edges, new Set([gkSub]));
    expect(layoutNodes.some((x) => !x.fold && x.key === APP.key)).toBe(true);
    expect(layoutNodes.some((x) => x.fold && x.kind === "app")).toBe(false);
    expect(layoutEdges.some((e) => e.src === "ghost" || e.dst === "ghost")).toBe(false);
  });

  it("异常数据兜底:父链成环的孤岛节点不静默丢失", () => {
    const X = n({ key: "a:21", kind: "ip", label: "10.0.0.1" });
    const Y = n({ key: "a:22", kind: "service", label: "10.0.0.1:3306" });
    const { layoutNodes } = groupAndCollapse([X, Y], [{ src: X.key, dst: Y.key }, { src: Y.key, dst: X.key }], new Set());
    expect(layoutNodes.filter((x) => !x.fold).map((x) => x.key).sort()).toEqual(["a:21", "a:22"]);
  });
});

describe("defaultCollapsed(大组默认折叠)", () => {
  it("超过阈值的 kind 组默认折叠,小分组与其它 kind 不受牵连", () => {
    const subs = Array.from({ length: 13 }, (_, i) => n({ key: `a:${i}`, kind: "subdomain", label: `s${i}.example.com` }));
    const nodes = [COMPANY, ROOT, ...subs];
    const edges = subs.map((s) => ({ src: s.key, dst: ROOT.key }));
    const collapsed = defaultCollapsed(nodes, edges, 12);
    expect(collapsed.has(groupKeyOf(ROOT.key, "subdomain"))).toBe(true);
    // 12 个恰好等于阈值 → 不折叠
    const subs12 = subs.slice(0, 12);
    expect(defaultCollapsed([COMPANY, ROOT, ...subs12], subs12.map((s) => ({ src: s.key, dst: ROOT.key })), 12).size).toBe(0);
  });
});

describe("computeZone(分区三值)", () => {
  it("后端 zone 是权威:kind 回退不得改写", () => {
    expect(computeZone(n({ key: "x", kind: "endpoint", zone: "internet" }))).toBe("internet");
    expect(computeZone(n({ key: "x", kind: "ip", zone: "internal" }))).toBe("internal");
  });

  it("无 zone 时按 kind 回退:域名族/IP→internet,service→boundary,app/endpoint→internal", () => {
    expect(computeZone(n({ key: "x", kind: "company" }))).toBe("internet");
    expect(computeZone(n({ key: "x", kind: "root_domain" }))).toBe("internet");
    expect(computeZone(n({ key: "x", kind: "subdomain" }))).toBe("internet");
    expect(computeZone(n({ key: "x", kind: "ip" }))).toBe("internet");
    expect(computeZone(n({ key: "x", kind: "service" }))).toBe("boundary");
    expect(computeZone(n({ key: "x", kind: "app" }))).toBe("internal");
    expect(computeZone(n({ key: "x", kind: "endpoint" }))).toBe("internal");
  });
});

describe("isDatabase(databaseEngine 识别)", () => {
  it("serviceType/label/pageTitle 命中已知引擎", () => {
    expect(databaseEngine(n({ key: "x", kind: "service", serviceType: "mysql" }))).toBe("mysql");
    expect(databaseEngine(n({ key: "x", kind: "service", label: "Postgres 14" }))).toBe("postgres");
    expect(databaseEngine(n({ key: "x", kind: "service", pageTitle: "Redis 缓存管理" }))).toBe("redis");
    expect(databaseEngine(n({ key: "x", kind: "service", label: "Microsoft SQL Server" }))).toBe("sqlserver");
    expect(databaseEngine(n({ key: "x", kind: "service", label: "MongoDB" }))).toBe("database");
    expect(isDatabase(n({ key: "x", kind: "service", label: "MongoDB" }))).toBe(true);
  });

  it("普通服务/域名不误报", () => {
    expect(databaseEngine(n({ key: "x", kind: "service", label: "nginx", serviceType: "http" }))).toBeNull();
    expect(isDatabase(n({ key: "x", kind: "root_domain", label: "example.com" }))).toBe(false);
  });
});

describe("assignZonePositions(分区坐标)", () => {
  it("全部节点有坐标;三区 x 严格递增;输出确定性", () => {
    const { layoutNodes } = groupAndCollapse(TREE, TREE_EDGES, new Set());
    const positions = assignZonePositions(layoutNodes);
    for (const x of layoutNodes) expect(positions.has(x.key)).toBe(true);
    const xOf = (zone: string) => layoutNodes.filter((x) => x.zone === zone).map((x) => positions.get(x.key)!.x);
    expect(Math.max(...xOf("internet"))).toBeLessThan(ZONE_X.boundary);
    expect(Math.max(...xOf("boundary"))).toBeLessThan(ZONE_X.internal);
    // 同输入两次调用结果一致(纯函数,无随机)
    expect(assignZonePositions(layoutNodes)).toEqual(positions);
  });
});

describe("内网资产模型节点(segment/pivot)", () => {
  it("segment/pivot 是合法 kind;segment 用 layer 分区,pivot 回退 internal", () => {
    expect(isCoverageKind("segment")).toBe(true);
    expect(isCoverageKind("pivot")).toBe(true);
    expect(computeZone(n({ key: "s:1", kind: "segment", zone: "boundary" }))).toBe("boundary");
    expect(computeZone(n({ key: "s:2", kind: "segment", segmentLayer: "internal" }))).toBe("internal");
    expect(computeZone(n({ key: "p:1", kind: "pivot" }))).toBe("internal");
  });

  it("path 边保留 rel;包含边不带 rel", () => {
    const nodes = [ROOT, SUB1, n({ key: "s:1", kind: "segment", zone: "internal" }), n({ key: "p:1", kind: "pivot" })];
    const edges = [
      { src: SUB1.key, dst: ROOT.key },
      { src: "p:1", dst: "s:1", rel: "reaches" },
    ];
    const { layoutEdges } = groupAndCollapse(nodes, edges, new Set());
    expect(layoutEdges).toContainEqual({ src: SUB1.key, dst: ROOT.key });
    expect(layoutEdges).toContainEqual({ src: "p:1", dst: "s:1", rel: "reaches" });
  });
});

describe("path 边与包含边同端点", () => {
  it("后到的 rel 边替换先到的无 rel 边，不丢可达语义", () => {
    const nodes = [ROOT, n({ key: "s:1", kind: "segment", zone: "internal" }), n({ key: "p:1", kind: "pivot" })];
    const edges = [
      { src: "p:1", dst: "s:1" },
      { src: "p:1", dst: "s:1", rel: "reaches" },
    ];
    const { layoutEdges } = groupAndCollapse(nodes, edges, new Set());
    expect(layoutEdges).toEqual([{ src: "p:1", dst: "s:1", rel: "reaches" }]);
  });
});
