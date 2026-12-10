import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useRepeaterStore } from "../useRepeaterStore";
import { useFuzzStore } from "../useFuzzStore";

// importRaw:HTTP 拦截页「发送到重放器」入口,语义 = setRequestText(raw)
// (解析出结构化请求;未完成报文保留文本不报错,send 时才校验)。

beforeEach(() => {
  useRepeaterStore.getState().reset();
});

afterEach(() => {
  useRepeaterStore.getState().reset();
  vi.restoreAllMocks();
});

describe("useRepeaterStore.importRaw", () => {
  it("写入 requestText 并解析出方法与路径", () => {
    const raw = "GET /api/flag HTTP/1.1\r\nHost: example.com\r\n\r\n";
    useRepeaterStore.getState().importRaw(raw);
    const s = useRepeaterStore.getState();
    expect(s.requestText).toBe(raw);
    expect(s.parsed).not.toBeNull();
    expect(s.parsed?.method).toBe("GET");
  });

  it("未完成报文保留文本不抛错", () => {
    useRepeaterStore.getState().importRaw("GET /half");
    const s = useRepeaterStore.getState();
    expect(s.requestText).toBe("GET /half");
    // 解析失败时 parsed 允许为 null 或部分结果,但 store 不得抛错
  });
});

describe("useRepeaterStore.sendToFuzzer", () => {
  it("把当前报文送入 fuzzer 模板", () => {
    const raw = "GET http://x/fuzz HTTP/1.1\r\nHost: x\r\n\r\n";
    useRepeaterStore.getState().importRaw(raw);
    useRepeaterStore.getState().sendToFuzzer();
    expect(useFuzzStore.getState().templateText).toContain("http://x/fuzz");
  });
});
