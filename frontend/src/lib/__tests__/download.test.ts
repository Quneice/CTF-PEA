// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { setApiBase, setApiToken } from "../api";
import { ApiError } from "../api";
import { apiDownload, downloadBlob, filenameFromDisposition } from "../download";

const fetchMock = vi.fn<typeof fetch>();

const createObjectURL = vi.fn(() => "blob:mock-url");
const revokeObjectURL = vi.fn();
const clickSpy = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});

beforeEach(() => {
  setApiBase("http://127.0.0.1:18787");
  setApiToken("jwt-1");
  vi.stubGlobal("fetch", fetchMock);
  fetchMock.mockReset();
  createObjectURL.mockClear();
  revokeObjectURL.mockClear();
  clickSpy.mockClear();
  (URL as unknown as Record<string, unknown>).createObjectURL = createObjectURL;
  (URL as unknown as Record<string, unknown>).revokeObjectURL = revokeObjectURL;
});

afterEach(() => {
  vi.unstubAllGlobals();
});

function blobResponse(status: number, headers: Record<string, string>, body = "DATA"): Response {
  return new Response(body, { status, headers });
}

describe("downloadBlob", () => {
  it("创建 objectURL 触发 a[download] 点击并回收", () => {
    const blob = new Blob(["x"], { type: "text/plain" });
    downloadBlob(blob, "report.csv");
    expect(createObjectURL).toHaveBeenCalledWith(blob);
    const anchor = clickSpy.mock.contexts[0] as unknown as HTMLAnchorElement;
    expect(anchor.download).toBe("report.csv");
    expect(anchor.href).toContain("blob:mock-url");
    expect(revokeObjectURL).toHaveBeenCalledWith("blob:mock-url");
    // 点击后锚点已从 DOM 移除
    expect(document.body.querySelector("a")).toBeNull();
  });
});

describe("filenameFromDisposition", () => {
  it("优先 RFC 5987 filename*(UTF-8 解码)", () => {
    expect(filenameFromDisposition("attachment; filename*=UTF-8''%E6%8A%A5%E5%91%8A.csv")).toBe("报告.csv");
  });
  it("回退传统 filename(带引号/裸 token)", () => {
    expect(filenameFromDisposition('attachment; filename="report.csv"')).toBe("report.csv");
    expect(filenameFromDisposition("attachment; filename=raw.txt; size=1")).toBe("raw.txt");
  });
  it("解析不到返回空串(由调用方给默认名)", () => {
    expect(filenameFromDisposition("attachment")).toBe("");
    expect(filenameFromDisposition("")).toBe("");
  });
});

describe("apiDownload", () => {
  it("fetch(blob) 带 Bearer 头,按 Content-Disposition 命名并触发下载", async () => {
    fetchMock.mockResolvedValue(
      blobResponse(200, { "Content-Disposition": `attachment; filename*=UTF-8''out.csv` }),
    );
    await apiDownload("/api/tasks/1/export");
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe("http://127.0.0.1:18787/api/tasks/1/export");
    expect((init?.headers as Record<string, string>).Authorization).toBe("Bearer jwt-1");
    const anchor = clickSpy.mock.contexts[0] as unknown as HTMLAnchorElement;
    expect(anchor.download).toBe("out.csv");
    expect(revokeObjectURL).toHaveBeenCalled();
  });

  it("无 Content-Disposition 时回退路径末段", async () => {
    fetchMock.mockResolvedValue(blobResponse(200, {}, "PKG"));
    await apiDownload("/api/tasks/9/files/bundle?deep=1");
    const anchor = clickSpy.mock.contexts[0] as unknown as HTMLAnchorElement;
    expect(anchor.download).toBe("bundle");
  });

  it("非 2xx 抛 ApiError(错误体与 api() 同构)", async () => {
    fetchMock.mockResolvedValue(
      new Response(JSON.stringify({ error: "文件不存在", code: "not_found" }), {
        status: 404,
        headers: { "Content-Type": "application/json" },
      }),
    );
    const err = (await apiDownload("/api/x").catch((e) => e)) as ApiError;
    expect(err).toBeInstanceOf(ApiError);
    expect(err.status).toBe(404);
    expect(err.code).toBe("not_found");
    expect(err.message).toBe("文件不存在");
  });

  it("网络失败归一化为 status=0 / code=network_error", async () => {
    fetchMock.mockRejectedValue(new TypeError("Failed to fetch"));
    const err = (await apiDownload("/api/x").catch((e) => e)) as ApiError;
    expect(err).toBeInstanceOf(ApiError);
    expect(err.status).toBe(0);
    expect(err.code).toBe("network_error");
  });
});
