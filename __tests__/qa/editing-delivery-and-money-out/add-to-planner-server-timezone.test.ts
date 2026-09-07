/**
 * Regression editing-delivery-and-money-out-03: server-local 09:00 placed a
 * Manila creator's delivered edit at midnight on the following day. Both
 * planner entry paths must use the shared creator-zone morning helper.
 * Behavioral zone/DST coverage lives in the draft route and editor tests;
 * this guard follows the helper when it is extracted to a shared module.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const ROOT = path.resolve(__dirname, "../../..");
const editor = readFileSync(path.join(ROOT, "lib/editor/creator-requests.ts"), "utf8");
const draft = readFileSync(path.join(ROOT, "app/api/posts/draft/route.ts"), "utf8");
const shared = readFileSync(path.join(ROOT, "lib/planner/default-time.ts"), "utf8");

describe("editing-delivery-and-money-out-03: both planner paths use creator time", () => {
  it("keeps the original server-local regression guard in the extracted shared function", () => {
    expect(shared).toContain("export function defaultPlannerScheduledAt");
    expect(shared).toContain("zonedWallTimeToUtc(");
    expect(shared).not.toMatch(/\.setHours\(\s*9/);
    expect(draft).not.toMatch(/\.setHours\(\s*9/);
  });
  it("both creation callers use the same creator timezone default", () => {
    expect(editor).toContain('from "@/lib/planner/default-time"');
    expect(draft).toContain('from "@/lib/planner/default-time"');
    expect(editor).toContain("await creatorTimeZone(args.creatorUserId)");
    expect(draft).toContain("await creatorPlannerTimeZone(userId!)");
  });
});
