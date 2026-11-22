import { describe, expect, it } from "vitest";
import { parseMentions } from "../mentions";

const agents = [
  { key: "recon", name: "侦察" },
  { key: "recon-detail", name: "深度侦察" },
  { key: "reporter", name: "报告" },
];

describe("parseMentions", () => {
  it("行首 @key 定位:start/end 覆盖 @+key", () => {
    expect(parseMentions("@recon 看一下", agents)).toEqual([{ key: "recon", start: 0, end: 6 }]);
  });

  it("中英混排:中文前缀/后缀相邻也能定位", () => {
    const text = "先让@reporter出报告,再喊@recon 扫一段";
    const ms = parseMentions(text, agents);
    const r1 = text.indexOf("@reporter");
    const r2 = text.indexOf("@recon 扫");
    expect(ms).toContainEqual({ key: "reporter", start: r1, end: r1 + "@reporter".length });
    expect(ms).toContainEqual({ key: "recon", start: r2, end: r2 + "@recon".length });
    expect(ms).toHaveLength(2);
  });

  it("长 key 优先:@recon-detail 不拆成 @recon", () => {
    expect(parseMentions("@recon-detail 处理", agents)).toEqual([{ key: "recon-detail", start: 0, end: 13 }]);
  });

  it("词中 @ 不算提及(前缀边界,上游 activeMention 语义)", () => {
    expect(parseMentions("mail a@recon.com", agents)).toEqual([]);
  });

  it("未知 key 与无提及返回空", () => {
    expect(parseMentions("@nobody hello", agents)).toEqual([]);
    expect(parseMentions("没有提及的普通文本", agents)).toEqual([]);
  });

  it("大小写不敏感,返回规范 key", () => {
    expect(parseMentions("@Recon 上", agents)).toEqual([{ key: "recon", start: 0, end: 6 }]);
  });
});
