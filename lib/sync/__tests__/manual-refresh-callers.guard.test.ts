import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const source = (path: string) => readFileSync(resolve(process.cwd(), path), "utf8");

describe("manual refresh callers", () => {
  it.each([
    "app/api/accounts/[id]/sync/route.ts",
    "app/api/campaigns/[id]/refresh-views/route.ts",
    "app/api/dashboard/route.ts",
    "app/api/brand/pay-cycles/[id]/refresh-views/route.ts",
  ])("opts %s into the manual account dispatcher", (path) => {
    const text = source(path);
    expect(text).toContain("createManualRefreshContext");
    expect(text).toContain("manualContext");
  });

  it.each([
    "app/api/brand/refresh/route.ts",
    "app/api/community/refresh/route.ts",
  ])("marks the shared roster sweep manual in %s", (path) => {
    expect(source(path)).toMatch(/syncBrandRoster\([\s\S]*manual:\s*true/);
  });

  it("keeps the payday scheduled sweep on the global provider behavior", () => {
    const text = source("lib/pay-cycle-payday-refresh.ts");
    expect(text).toContain("syncBrandRoster(brandId)");
    expect(text).not.toContain("manual: true");
  });
});
