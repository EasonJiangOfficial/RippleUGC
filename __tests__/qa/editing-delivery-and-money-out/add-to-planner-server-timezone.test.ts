/**
 * editing-delivery-and-money-out-03 (MINOR) — when a creator adds a delivered
 * edit to the planner, the new ScheduledPost is scheduled at 09:00 in the
 * SERVER's local zone, with no creator timezone consulted. A creator in Manila
 * whose delivery is added while the server clock is at 09:00 PDT gets a post
 * scheduled for 00:00 the next day, Manila time.
 *
 * Black-box repro on lane editing_delivery (QA_PORT=3102): deliver an edit that
 * carries a planner row, then POST /api/editing/requests/<id>/add-to-planner
 * (or call addDeliveredEditToPlanner directly with an injected `now` of 14:00
 * local). Observed scheduledAt = 2026-09-05T16:00:00.000Z = 09:00 PDT =
 * 12:00 AM Manila. The hour is the server offset, not the creator's morning.
 *
 * White-box witness: defaultScheduledAt uses `d.setHours(9,…)` — local, not a
 * timezone-aware conversion. Same bug family the map flags as suspect C2 (no
 * creator timezone is read anywhere on this path). RED until the schedule is
 * built in the creator's zone.
 *
 * Suspected cause: lib/editor/creator-requests.ts:557-561 defaultScheduledAt
 * (d.setHours(9, 0, 0, 0)); consumed at :685.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const ROOT = path.resolve(__dirname, "../../..");
const src = readFileSync(path.join(ROOT, "lib/editor/creator-requests.ts"), "utf8");

const fn = (() => {
  const start = src.indexOf("function defaultScheduledAt");
  const end = src.indexOf("export async function addDeliveredEditToPlanner");
  return src.slice(start, end);
})();

describe("editing-delivery-and-money-out-03: add-to-planner uses the server zone", () => {
  it("defaultScheduledAt was located", () => {
    expect(fn.length).toBeGreaterThan(0);
  });

  it("must not fix the schedule to the server's local 09:00 (RED today)", () => {
    // `setHours` is local-zone; a creator-timezone-aware build would use a UTC
    // offset derived from the creator's IANA zone instead.
    expect(fn).not.toMatch(/\.setHours\(\s*9/);
  });
});
