import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

describe("Top 10 admin plan label", () => {
  it("passes the API account status to the shared selector", () => {
    const source = readFileSync("app/admin/components/AdminStatsTab.tsx", "utf8");
    expect(source).toMatch(/<AdminPlanControl\s+plan=\{u\.plan\}\s+displayPlan=\{u\.planDisplay\}/);
  });
});
