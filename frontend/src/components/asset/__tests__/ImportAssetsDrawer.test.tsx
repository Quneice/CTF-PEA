// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import ImportAssetsDrawer from "../ImportAssetsDrawer";
import { setApiBase, setApiToken } from "@/lib/api";
import { useAssetImportStore } from "@/stores/useAssetImportStore";

// 组件契约(设计 §11):三 tab(引擎导入/文件导入/导入历史)
// - 引擎:平台选择 → 查询输入 → 搜索 → 预览表(host/port/protocol/title/country/已存在徽章)→ 勾选 → 导入按钮带计数
// - 文件:上传 → 解析同预览表 → 导入
// - 历史:批次列表 + 回滚按钮(ConfirmDialog)+ deleted/skipped toast 语义
function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}

const BASE = "http://127.0.0.1:18787";

const record = {
  engine: "fofa",
  ip: "203.0.113.90",
  port: 443,
  protocol: "https",
  domain: "example.io",
  url: "https://www.example.io/",
  title: "Example",
  country: "中国",
  preexisting: false,
};

function renderDrawer(open = true) {
  return render(<ImportAssetsDrawer open={open} onClose={() => undefined} />);
}

describe("ImportAssetsDrawer", () => {
  beforeEach(() => {
    setApiBase(BASE);
    setApiToken("t");
  });
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
    useAssetImportStore.getState().reset();
  });

  it("open=false 不渲染;open=true 渲染三个 tab", () => {
    renderDrawer(false);
    expect(screen.queryByText("引擎导入")).toBeNull();
    renderDrawer(true);
    expect(screen.getByText("引擎导入")).toBeDefined();
    expect(screen.getByText("文件导入")).toBeDefined();
    expect(screen.getByText("导入历史")).toBeDefined();
  });

  it("搜索后渲染预览行与已存在徽章,导入按钮显示勾选计数", async () => {
    const fetchMock = vi.fn((input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith("/search")) {
        return Promise.resolve(jsonResponse(200, { total: 1, records: [{ ...record, preexisting: true }], truncated: false }));
      }
      return Promise.resolve(jsonResponse(200, {}));
    });
    vi.stubGlobal("fetch", fetchMock);

    renderDrawer();
    fireEvent.change(screen.getByPlaceholderText(/域名或 IP/), { target: { value: "example.io" } });
    fireEvent.click(screen.getByRole("button", { name: /查询/ }));

    await waitFor(() => expect(screen.getByText("https://www.example.io/")).toBeDefined());
    expect(screen.getByText("库内已存在")).toBeDefined();
    expect(screen.getByText("https://www.example.io/")).toBeDefined();

    fireEvent.click(screen.getByLabelText(/选择记录/));
    const importBtn = screen.getByRole("button", { name: /导入/ }) as HTMLButtonElement;
    expect(importBtn.textContent).toContain("1");
    expect(importBtn.disabled).toBe(false);
  });

  it("导入按钮带勾选提交 import 并展示统计", async () => {
    const fetchMock = vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.endsWith("/search")) return Promise.resolve(jsonResponse(200, { total: 1, records: [record], truncated: false }));
      if (url.endsWith("/import")) {
        const body = JSON.parse(String(init?.body));
        return Promise.resolve(
          jsonResponse(200, { batch_key: body.records.length === 1 ? "imp_ok" : "imp_wrong", imported: 1, updated: 0, failed: 0, errors: [] }),
        );
      }
      return Promise.resolve(jsonResponse(200, {}));
    });
    vi.stubGlobal("fetch", fetchMock);

    renderDrawer();
    fireEvent.change(screen.getByPlaceholderText(/域名或 IP/), { target: { value: "example.io" } });
    fireEvent.click(screen.getByRole("button", { name: /查询/ }));
    await waitFor(() => expect(screen.getByText("https://www.example.io/")).toBeDefined());

    fireEvent.click(screen.getByLabelText(/选择记录/));
    fireEvent.click(screen.getByRole("button", { name: /导入/ }));

    // toast 走全局容器(本测试未挂载),断言 store 的提交统计
    await waitFor(() => expect(useAssetImportStore.getState().lastCommit).toEqual({ batchKey: "imp_ok", imported: 1, updated: 0, failed: 0 }));
    const importCall = fetchMock.mock.calls.find(([p]) => String(p).endsWith("/import"));
    const body = JSON.parse(String((importCall?.[1] as RequestInit).body));
    expect(body.records).toHaveLength(1);
    expect(body.source.type).toBe("engine");
    expect(body.source.engine).toBe("fofa");
  });

  it("文件 tab:选择文件后解析并渲染预览", async () => {
    const fetchMock = vi.fn((input: RequestInfo | URL) => {
      if (String(input).endsWith("/parse")) {
        return Promise.resolve(
          jsonResponse(200, { records: [{ ...record, url: "https://csv.example.io/" }], detected_format: { engine: "fofa", container: "csv" }, warnings: [] }),
        );
      }
      return Promise.resolve(jsonResponse(200, {}));
    });
    vi.stubGlobal("fetch", fetchMock);

    renderDrawer();
    fireEvent.click(screen.getByText("文件导入"));
    const input = screen.getByLabelText(/选择文件/) as HTMLInputElement;
    const file = new File(["host,ip"], "fofa.csv", { type: "text/csv" });
    await fireEvent.change(input, { target: { files: [file] } });
    await waitFor(() => expect(screen.getByText("https://csv.example.io/")).toBeDefined());
    expect(screen.getByText(/fofa · csv/)).toBeDefined();
  });

  it("解析失败后显示手选格式兜底(终审 Important#10)", async () => {
    let failParse = true;
    const fetchMock = vi.fn((input: RequestInfo | URL) => {
      if (String(input).endsWith("/parse")) {
        if (failParse) return Promise.resolve(jsonResponse(400, { error: "无法从列头识别引擎格式,请手选引擎" }));
        return Promise.resolve(
          jsonResponse(200, { records: [{ ...record, url: "https://picked.example.io/" }], detected_format: { engine: "fofa", container: "csv" }, warnings: [] }),
        );
      }
      return Promise.resolve(jsonResponse(200, {}));
    });
    vi.stubGlobal("fetch", fetchMock);

    renderDrawer();
    fireEvent.click(screen.getByText("文件导入"));
    const input = screen.getByLabelText(/选择文件/) as HTMLInputElement;
    await fireEvent.change(input, { target: { files: [new File(["junk"], "junk.bin")] } });
    await waitFor(() => expect(screen.getByText(/无法从列头识别引擎格式/)).toBeDefined());

    // 手选引擎 + 容器后重试
    fireEvent.change(screen.getByLabelText("手选引擎"), { target: { value: "fofa" } });
    fireEvent.change(screen.getByLabelText("手选容器"), { target: { value: "csv" } });
    failParse = false;
    fireEvent.click(screen.getByRole("button", { name: /重试解析/ }));
    await waitFor(() => expect(screen.getByText("https://picked.example.io/")).toBeDefined());
  });

  it("公司下拉:打开抽屉拉取公司列表,选择后写入 store companyId", async () => {
    const fetchMock = vi.fn((input: RequestInfo | URL) => {
      if (String(input).endsWith("/companies")) {
        return Promise.resolve(
          jsonResponse(200, [
            { id: 3, name: "Alpha 公司", nkey: "alpha", scope: [], asset_count: 0, created_at: "2026-12-03" },
            { id: 9, name: "Beta 公司", nkey: "beta", scope: [], asset_count: 0, created_at: "2026-12-03" },
          ]),
        );
      }
      return Promise.resolve(jsonResponse(200, {}));
    });
    vi.stubGlobal("fetch", fetchMock);

    renderDrawer();
    const sel = await waitFor(() => screen.getByLabelText("导入到公司")) as HTMLSelectElement;
    await waitFor(() => expect(sel.textContent).toContain("Beta 公司"));
    fireEvent.change(sel, { target: { value: "9" } });
    expect(useAssetImportStore.getState().companyId).toBe(9);
  });

  it("预览表分页:150 条按页渲染,可翻页", () => {
    const pool = Array.from({ length: 150 }, (_, i) => ({
      ...record,
      ip: `10.0.${Math.floor(i / 256) % 256}.${i % 250}`,
      url: `https://h${i}.example.io/`,
    }));
    useAssetImportStore.setState({ records: pool });

    renderDrawer();
    expect(screen.getByText("https://h0.example.io/")).toBeDefined();
    expect(screen.queryByText("https://h149.example.io/")).toBeNull();

    // 第 1 → 第 2 页(50..99)
    fireEvent.click(screen.getByRole("button", { name: /下一页/ }));
    expect(screen.getByText("https://h50.example.io/")).toBeDefined();
    expect(screen.queryByText("https://h0.example.io/")).toBeNull();
    // 第 2 → 第 3 页(100..149)
    fireEvent.click(screen.getByRole("button", { name: /下一页/ }));
    expect(screen.getByText("https://h149.example.io/")).toBeDefined();
    // 上一页回第 2 页
    fireEvent.click(screen.getByRole("button", { name: /上一页/ }));
    expect(screen.getByText("https://h50.example.io/")).toBeDefined();
  });

  it("导入中显示分块进度,导入完成恢复", () => {
    useAssetImportStore.setState({
      records: [record],
      selectedIds: ["engine:0"],
      importing: true,
      importProgress: { done: 2000, total: 5000 },
    });
    renderDrawer();
    const btn = screen.getByRole("button", { name: /导入/ }) as HTMLButtonElement;
    expect(btn.textContent).toContain("2000/5000");
    expect(btn.disabled).toBe(true);
  });

  it("历史 tab:渲染批次并经确认后回滚", async () => {
    let rolled = false;
    const batchRow = { id: 1, batch_key: "imp_1", name: "FOFA domain=x", source_type: "engine", engine: "fofa", imported: 3, updated: 1, failed: 0, created_at: "2026-12-03T10:00:00Z" };
    const fetchMock = vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.includes("/batches") && (init?.method ?? "GET") === "GET") {
        return Promise.resolve(jsonResponse(200, rolled ? [] : [batchRow]));
      }
      if (url.includes("/batches/imp_1") && init?.method === "DELETE") {
        rolled = true;
        return Promise.resolve(jsonResponse(200, { deleted: 3, skipped: 1 }));
      }
      return Promise.resolve(jsonResponse(200, {}));
    });
    vi.stubGlobal("fetch", fetchMock);

    renderDrawer();
    fireEvent.click(screen.getByText("导入历史"));
    await waitFor(() => expect(screen.getByText(/FOFA domain=x/)).toBeDefined());
    expect(screen.getByText(/新建 3/)).toBeDefined();

    fireEvent.click(screen.getByRole("button", { name: /回滚/ }));
    // ConfirmDialog 二次确认
    fireEvent.click(screen.getByRole("button", { name: "确认" }));
    await waitFor(() => expect(useAssetImportStore.getState().batches).toEqual([]));
  });
});
