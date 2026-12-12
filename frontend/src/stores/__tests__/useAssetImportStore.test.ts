import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { setApiBase, setApiToken } from "../../lib/api";
import { useAssetImportStore } from "../useAssetImportStore";

// server 契约(server/asset_imports.go,已 grep 核实):
// - POST /api/asset-imports/engines/{engine}/search {query|simple_target,page,size,proxy}
//   → {total, records:[EngineRecord], truncated}(401/400/502 → {error})
// - POST /api/asset-imports/file/parse multipart file= → {records, detected_format, warnings}
// - POST /api/asset-imports/import {records, source{type,engine?,query?,file_name?}, task_id?}
//   → {batch_key, imported, updated, failed, errors[]}
// - GET /api/asset-imports/batches → ImportBatch[]
// - DELETE /api/asset-imports/batches/{key} → {deleted, skipped}
function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}

const BASE = "http://127.0.0.1:18787";

const engineRecord = {
  engine: "fofa",
  ip: "203.0.113.90",
  port: 443,
  protocol: "https",
  domain: "example.io",
  url: "https://www.example.io/",
  title: "Imp",
  preexisting: false,
};

describe("useAssetImportStore", () => {
  beforeEach(() => {
    setApiBase(BASE);
    setApiToken("t");
  });

  afterEach(() => {
    vi.restoreAllMocks();
    useAssetImportStore.getState().reset();
  });

  it("search 把预览记录与 total 写入状态", async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      jsonResponse(200, { total: 42, records: [engineRecord], truncated: false }),
    );
    vi.stubGlobal("fetch", fetchMock);

    await useAssetImportStore.getState().search();

    const st = useAssetImportStore.getState();
    expect(st.records).toHaveLength(1);
    expect(st.records[0].ip).toBe("203.0.113.90");
    expect(st.total).toBe(42);
    expect(st.truncated).toBe(false);
    expect(st.searching).toBe(false);
    expect(st.searchError).toBeNull();
    // 请求契约:POST + JSON body 带当前引擎与 query
    const [path, init] = fetchMock.mock.calls[0];
    expect(String(path)).toBe(`${BASE}/api/asset-imports/engines/fofa/search`);
    const body = JSON.parse(String(init.body));
    expect(body.query ?? "").toBe(st.query);
    expect(body.page).toBe(1);
  });

  it("search 失败时 error 记录文案且清空旧结果", async () => {
    useAssetImportStore.setState({ records: [engineRecord] });
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(jsonResponse(400, { error: "尚未配置凭据" })),
    );
    await useAssetImportStore.getState().search();
    const st = useAssetImportStore.getState();
    expect(st.searchError).toBe("尚未配置凭据");
    expect(st.records).toEqual([]);
  });

  it("toggleSelect 维护勾选集合,selectAll 全选本页", () => {
    useAssetImportStore.setState({ records: [{ ...engineRecord, preexisting: true }, { ...engineRecord }] });
    useAssetImportStore.getState().toggleSelect("engine:0");
    useAssetImportStore.getState().toggleSelect("engine:1");
    expect(useAssetImportStore.getState().selectedIds).toEqual(expect.arrayContaining(["engine:0", "engine:1"]));
    useAssetImportStore.getState().toggleSelect("engine:1");
    expect(useAssetImportStore.getState().selectedIds).toEqual(["engine:0"]);
    useAssetImportStore.getState().selectAll("engine");
    expect(useAssetImportStore.getState().selectedIds).toHaveLength(2);
  });

  it("selectAll 按来源 tab 取池:file tab 选解析记录(终审 Important#4)", () => {
    useAssetImportStore.setState({
      records: [{ ...engineRecord }],
      parsedRecords: [{ ...engineRecord, ip: "1.1.1.1" }, { ...engineRecord, ip: "2.2.2.2" }],
    });
    useAssetImportStore.getState().selectAll("file");
    expect(useAssetImportStore.getState().selectedIds).toHaveLength(2);
    useAssetImportStore.getState().clearSelection();
    useAssetImportStore.getState().selectAll("engine");
    expect(useAssetImportStore.getState().selectedIds).toHaveLength(1);
  });

  it("importSelected 只带勾选记录,payload 含 source 溯源", async () => {
    useAssetImportStore.setState({
      records: [{ ...engineRecord }, { ...engineRecord, ip: "1.1.1.1" }],
      selectedIds: ["engine:0"],
      engine: "fofa",
      query: 'domain="example.io"',
    });
    const fetchMock = vi.fn().mockResolvedValue(
      jsonResponse(200, { batch_key: "imp_x", imported: 1, updated: 0, failed: 0, errors: [] }),
    );
    vi.stubGlobal("fetch", fetchMock);

    const result = await useAssetImportStore.getState().importSelected();

    expect(result).toEqual({ batchKey: "imp_x", imported: 1, updated: 0, failed: 0 });
    const [path, init] = fetchMock.mock.calls[0];
    expect(String(path)).toBe(`${BASE}/api/asset-imports/import`);
    const body = JSON.parse(String(init.body));
    expect(body.records).toHaveLength(1);
    expect(body.records[0].ip).toBe("203.0.113.90");
    expect(body.source).toEqual({ type: "engine", engine: "fofa", query: 'domain="example.io"' });
  });

  it("search 与 parse 互斥清池,truncated 与手选格式透传(终审 Important#4/#6/#10)", async () => {
    useAssetImportStore.setState({ parsedRecords: [{ ...engineRecord }] });
    const fetchMock = vi.fn((input: RequestInfo | URL, _init?: RequestInit) => {
      const url = String(input);
      if (url.endsWith("/search")) {
        return Promise.resolve(jsonResponse(200, { total: 1, records: [engineRecord], truncated: false }));
      }
      if (url.endsWith("/parse")) {
        return Promise.resolve(
          jsonResponse(200, { records: [{ ...engineRecord, ip: "9.9.9.9" }], detected_format: { engine: "quake", container: "json" }, warnings: [] }),
        );
      }
      return Promise.resolve(jsonResponse(200, {}));
    });
    vi.stubGlobal("fetch", fetchMock);

    await useAssetImportStore.getState().search();
    let st = useAssetImportStore.getState();
    expect(st.records).toHaveLength(1);
    expect(st.parsedRecords).toEqual([]);

    const file = new File(["host,ip"], "export.csv", { type: "text/csv" });
    await useAssetImportStore.getState().parse(file, { engine_format: "fofa", container: "csv" });
    st = useAssetImportStore.getState();
    expect(st.parsedRecords).toHaveLength(1);
    expect(st.records).toEqual([]);
    expect(st.parseFileName).toBe("export.csv");

    const parseCall = fetchMock.mock.calls.find(([p]) => String(p).endsWith("/parse"));
    const form = (parseCall?.[1] as RequestInit | undefined)?.body as FormData;
    expect(form.get("engine_format")).toBe("fofa");
    expect(form.get("container")).toBe("csv");
  });

  it("parseFile 走 multipart 上传(不强制 JSON Content-Type)并记录 detected_format", async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      jsonResponse(200, {
        records: [engineRecord],
        detected_format: { engine: "fofa", container: "csv" },
        warnings: [],
      }),
    );
    vi.stubGlobal("fetch", fetchMock);

    const file = new File(["host,ip\n"], "fofa.csv", { type: "text/csv" });
    await useAssetImportStore.getState().parse(file);

    const st = useAssetImportStore.getState();
    expect(st.parsedRecords).toHaveLength(1);
    expect(st.detectedFormat).toEqual({ engine: "fofa", container: "csv" });
    const [path, init] = fetchMock.mock.calls[0];
    expect(String(path)).toBe(`${BASE}/api/asset-imports/file/parse`);
    expect(init.method).toBe("POST");
    expect(init.body).toBeInstanceOf(FormData);
    const headers = init.headers as Record<string, string>;
    expect(headers["Content-Type"]).toBeUndefined();
  });

  it("importSelected 带 company_id 显式归属(未设置时不带该字段)", async () => {
    useAssetImportStore.setState({
      records: [{ ...engineRecord }],
      selectedIds: ["engine:0"],
      companyId: 7,
    });
    const fetchMock = vi.fn().mockResolvedValue(
      jsonResponse(200, { batch_key: "imp_c", imported: 1, updated: 0, failed: 0, errors: [] }),
    );
    vi.stubGlobal("fetch", fetchMock);

    await useAssetImportStore.getState().importSelected();

    const body = JSON.parse(String(fetchMock.mock.calls[0][1].body));
    expect(body.company_id).toBe(7);

    // 未指定公司:不带 company_id 字段
    useAssetImportStore.setState({ companyId: null, selectedIds: ["engine:0"] });
    await useAssetImportStore.getState().importSelected();
    const body2 = JSON.parse(String(fetchMock.mock.calls[1][1].body));
    expect(body2.company_id).toBeUndefined();
  });

  it("importSelected 分块提交:2000/块顺序上传,共享 batch_key 并聚合结果与进度", async () => {
    const total = 5000;
    const pool = Array.from({ length: total }, (_, i) => ({ ...engineRecord, ip: `10.1.${Math.floor(i / 256) % 256}.${i % 256}` }));
    useAssetImportStore.setState({
      records: pool,
      selectedIds: pool.map((_, i) => `engine:${i}`),
    });

    const seenBodies: Array<{ records: unknown[]; batch_key?: string }> = [];
    const progressAtSecondCall: Array<number | undefined> = [];
    let call = 0;
    const fetchMock = vi.fn((_input: RequestInfo | URL, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body));
      seenBodies.push(body);
      call += 1;
      if (call === 2) {
        progressAtSecondCall.push(useAssetImportStore.getState().importProgress?.done);
      }
      const imported = Math.min(2000, total - (call - 1) * 2000);
      return Promise.resolve(
        jsonResponse(200, { batch_key: "imp_chunked", imported, updated: 0, failed: 0, errors: [] }),
      );
    });
    vi.stubGlobal("fetch", fetchMock);

    const result = await useAssetImportStore.getState().importSelected();

    // 5000 条 → 3 个请求:2000+2000+1000
    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect(seenBodies[0].records).toHaveLength(2000);
    expect(seenBodies[1].records).toHaveLength(2000);
    expect(seenBodies[2].records).toHaveLength(1000);
    // 首个响应的 batch_key 透传给后续分块
    expect(seenBodies[0].batch_key).toBeUndefined();
    expect(seenBodies[1].batch_key).toBe("imp_chunked");
    expect(seenBodies[2].batch_key).toBe("imp_chunked");
    // 第二块发出时进度已到 2000
    expect(progressAtSecondCall[0]).toBe(2000);
    // 聚合结果
    expect(result).toEqual({ batchKey: "imp_chunked", imported: 5000, updated: 0, failed: 0 });
    // 结束后进度清空、勾选清空
    const st = useAssetImportStore.getState();
    expect(st.importProgress).toBeNull();
    expect(st.selectedIds).toEqual([]);
  });

  it("分块中途失败:错误文案带已入库进度与批次 key,进度清空", async () => {
    const pool = Array.from({ length: 4000 }, (_, i) => ({ ...engineRecord, ip: `10.2.${Math.floor(i / 256) % 256}.${i % 256}` }));
    useAssetImportStore.setState({ records: pool, selectedIds: pool.map((_, i) => `engine:${i}`) });
    let call = 0;
    vi.stubGlobal(
      "fetch",
      vi.fn().mockImplementation(() => {
        call += 1;
        if (call === 1) {
          return Promise.resolve(jsonResponse(200, { batch_key: "imp_partial", imported: 2000, updated: 0, failed: 0, errors: [] }));
        }
        return Promise.resolve(jsonResponse(500, { error: "数据库错误" }));
      }),
    );

    const result = await useAssetImportStore.getState().importSelected();

    expect(result).toBeNull();
    const st = useAssetImportStore.getState();
    expect(st.importing).toBe(false);
    expect(st.importProgress).toBeNull();
    // 防止用户以为什么都没导入:提示已入库数量与批次(可回滚)
    expect(st.importError).toContain("2000");
    expect(st.importError).toContain("imp_partial");
  });

  it("rollback 调 DELETE 并刷新批次列表", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(jsonResponse(200, { deleted: 3, skipped: 1 }))
      .mockResolvedValueOnce(
        jsonResponse(200, [
          { id: 1, batch_key: "imp_x", name: "FOFA q", source_type: "engine", imported: 3, updated: 0, failed: 0, created_at: "2026-12-03" },
        ]),
      );
    vi.stubGlobal("fetch", fetchMock);

    const result = await useAssetImportStore.getState().rollback("imp_x");

    expect(result).toEqual({ deleted: 3, skipped: 1 });
    const [delPath, delInit] = fetchMock.mock.calls[0];
    expect(String(delPath)).toBe(`${BASE}/api/asset-imports/batches/imp_x`);
    expect(delInit.method).toBe("DELETE");
    expect(useAssetImportStore.getState().batches).toHaveLength(1);
  });

  it("loadBatches 拉取批次列表", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(jsonResponse(200, [])),
    );
    await useAssetImportStore.getState().loadBatches();
    expect(useAssetImportStore.getState().batches).toEqual([]);
  });
});
