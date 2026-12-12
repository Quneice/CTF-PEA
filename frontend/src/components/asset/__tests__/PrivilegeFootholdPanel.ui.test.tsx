// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import PrivilegeFootholdPanel from "../PrivilegeFootholdPanel";
import type { AssetPrivilege } from "@/lib/types";

afterEach(cleanup);

describe("PrivilegeFootholdPanel", () => {
  it("shows account, level, exploitation method, notes and evidence", () => {
    const privileges: AssetPrivilege[] = [
      {
        id: 1,
        taskId: 3,
        assetId: 496,
        targetScope: "host",
        account: "root",
        privilegeLevel: "root",
        accessMethod: "ssh(源自 RuoYi 定时任务 RCE)",
        status: "active",
        obtainedAt: "2026-12-10T11:10:27Z",
        notes: "利用方式: 登录 vfadmin 后台 → 定时任务 eval → 写 authorized_keys",
        evidence: { text: "uid=0(root) gid=0(root)" },
      },
    ];
    render(<PrivilegeFootholdPanel privileges={privileges} footholds={[]} />);
    expect(screen.getByText("已获权限")).toBeTruthy();
    expect(screen.getAllByText("root")).toHaveLength(2); // 账号 + 权限级别
    expect(screen.getByText(/RuoYi 定时任务 RCE/)).toBeTruthy();
    expect(screen.getByText(/利用方式: 登录 vfadmin 后台/)).toBeTruthy();
    expect(screen.getByText("证据")).toBeTruthy();
    expect(screen.getByText(/uid=0\(root\)/)).toBeTruthy();
  });
});
