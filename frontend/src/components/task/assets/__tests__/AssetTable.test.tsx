import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { Asset, AssetKind } from "@/lib/types";
import AssetTable from "../AssetTable";

const KINDS: AssetKind[] = ["root_domain", "ip", "subdomain", "app", "service", "endpoint"];

function asset(kind: AssetKind): Asset {
  return { id: 1, kind, taskIds: [], lastSeen: "" };
}

describe("AssetTable", () => {
  it("renders one data cell per header for every kind", () => {
    for (const kind of KINDS) {
      const html = renderToStaticMarkup(
        <AssetTable
          kind={kind}
          assets={[asset(kind)]}
          loading={false}
          appliedDsl={false}
          removing={false}
          onRemove={() => {}}
        />,
      );
      const headers = (html.match(/<th\b/g) ?? []).length;
      const cells = (html.match(/<td\b/g) ?? []).length;
      expect(headers, `${kind} header/data cell mismatch`).toBe(cells);
      expect(html, `${kind} nests a <td> inside a <td>`).not.toMatch(/<td[^>]*>\s*<td/);
    }
  });
});
