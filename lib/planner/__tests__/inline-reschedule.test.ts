/**
 * Which planner rows get the hover calendar on their DATE cell.
 *
 * The list here has to stay in lockstep with `editableStatuses` in
 * `app/api/posts/[id]/route.ts` — the last case asserts exactly that, by
 * reading the route source, so a widened or narrowed route can't silently
 * leave the UI drawing a control whose write would 409.
 */
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  canRescheduleInline,
  INLINE_RESCHEDULABLE_STATUSES,
  inlineRescheduleMinLeadMinutes,
} from "@/lib/planner/inline-reschedule";
import { BOOSTED_MIN_LEAD_MINUTES, HELD_BOOSTED_MIN_LEAD_MINUTES } from "@/lib/scheduling/lead-time";

describe("canRescheduleInline", () => {
  it.each(["SCHEDULED", "FAILED", "PENDING_APPROVAL", "REJECTED"])(
    "allows an inline reschedule on a %s row",
    (status) => {
      expect(canRescheduleInline({ status })).toBe(true);
    },
  );

  it.each(["PUBLISHED", "PUBLISHING", "CANCELLED", "DRAFT", "POSTED"])(
    "offers NO control on a %s row — the PATCH would be refused",
    (status) => {
      expect(canRescheduleInline({ status })).toBe(false);
    },
  );

  it("never offers it on a synthetic placeholder — there is no post to PATCH", () => {
    expect(
      canRescheduleInline({ status: "SCHEDULED", isPlaceholder: true }),
    ).toBe(false);
  });

  it("never offers it on a tutorial row — the route 403s every edit to one", () => {
    expect(
      canRescheduleInline({
        status: "SCHEDULED",
        description: "[Tutorial] your first post",
      }),
    ).toBe(false);
    // A description that merely MENTIONS the word is a normal post.
    expect(
      canRescheduleInline({
        status: "SCHEDULED",
        description: "a tutorial on cold brew",
      }),
    ).toBe(true);
  });

  it("tolerates a null/absent description", () => {
    expect(canRescheduleInline({ status: "SCHEDULED", description: null })).toBe(
      true,
    );
  });

  it("mirrors the PATCH route's editableStatuses exactly", () => {
    const source = readFileSync(
      join(process.cwd(), "app/api/posts/[id]/route.ts"),
      "utf8",
    );
    const match = source.match(/const editableStatuses = \[([^\]]*)\]/);
    expect(match).toBeTruthy();
    const routeStatuses = match![1]
      .split(",")
      .map((s) => s.trim().replace(/^["']|["']$/g, ""))
      .filter(Boolean);
    expect([...routeStatuses].sort()).toEqual(
      [...INLINE_RESCHEDULABLE_STATUSES].sort(),
    );
  });
});

// Ruling 2026-10-17: a held Boosted row's calendar starts at the held floor
// (4h + the 10-minute margin), the same number PATCH enforces.
describe("inlineRescheduleMinLeadMinutes", () => {
  it("held Boosted rows get the held floor, other Boosted rows 3h, normal rows none", () => {
    expect(inlineRescheduleMinLeadMinutes({ premiumRail: true, status: "PENDING_APPROVAL" })).toBe(HELD_BOOSTED_MIN_LEAD_MINUTES);
    expect(HELD_BOOSTED_MIN_LEAD_MINUTES).toBe(250);
    expect(inlineRescheduleMinLeadMinutes({ premiumRail: true, status: "SCHEDULED" })).toBe(BOOSTED_MIN_LEAD_MINUTES);
    expect(inlineRescheduleMinLeadMinutes({ premiumRail: false, status: "PENDING_APPROVAL" })).toBe(0);
    expect(inlineRescheduleMinLeadMinutes({ premiumRail: null, status: "SCHEDULED" })).toBe(0);
  });

  it("the planner row picker passes it", () => {
    const table = readFileSync(join(process.cwd(), "components/posts/PostPlannerTable.tsx"), "utf8");
    expect(table).toMatch(/minLeadMinutes=\{isPlaceholder \? 0 : inlineRescheduleMinLeadMinutes\(post, campaign\)\}/);
    // Both row call sites hand the row its campaign, or every FAILED row falls to "not on the board".
    expect(table.match(/campaign=\{campaignFor\(post\.campaignId\)\}/g)).toHaveLength(2);
  });

  // #1802 gap: the server applies the held floor when a new time NEWLY holds
  // the row, not only when it is held already. A FAILED Boosted row is re-held
  // by its own creator flag (own campaign) or by a brand gate.
  const own = { id: "c1", brandId: null, requireApproval: false, approvalMode: "NONE" };
  const brandGated = { id: "c2", brandId: "b1", requireApproval: true, approvalMode: "ON_SITE", brand: { orgType: "BRAND" } };
  const brandOpen = { id: "c3", brandId: "b1", requireApproval: false, approvalMode: "NONE", brand: { orgType: "BRAND" } };
  const failed = (extra: object) => ({ premiumRail: true, status: "FAILED", campaignId: "c1", ...extra });

  it("a FAILED Boosted row the save re-holds gets the held floor", () => {
    expect(inlineRescheduleMinLeadMinutes(failed({ creatorRequireApproval: true }), own)).toBe(HELD_BOOSTED_MIN_LEAD_MINUTES);
    expect(inlineRescheduleMinLeadMinutes(failed({ creatorRequireApproval: true, campaignId: null }), null)).toBe(HELD_BOOSTED_MIN_LEAD_MINUTES);
    expect(inlineRescheduleMinLeadMinutes(failed({ campaignId: "c2" }), brandGated)).toBe(HELD_BOOSTED_MIN_LEAD_MINUTES);
  });

  it("a FAILED Boosted row the save does NOT hold keeps the 3h floor", () => {
    expect(inlineRescheduleMinLeadMinutes(failed({ creatorRequireApproval: false }), own)).toBe(BOOSTED_MIN_LEAD_MINUTES);
    expect(inlineRescheduleMinLeadMinutes(failed({ creatorRequireApproval: null, campaignId: null }), null)).toBe(BOOSTED_MIN_LEAD_MINUTES);
    // The brand owns the gate: a creator flag cannot second-guess an open brand gate.
    expect(inlineRescheduleMinLeadMinutes(failed({ creatorRequireApproval: true, campaignId: "c3" }), brandOpen)).toBe(BOOSTED_MIN_LEAD_MINUTES);
  });

  it("a campaign not on the board fails closed to the held floor on a FAILED row only", () => {
    expect(inlineRescheduleMinLeadMinutes(failed({ creatorRequireApproval: false }), undefined)).toBe(HELD_BOOSTED_MIN_LEAD_MINUTES);
    expect(inlineRescheduleMinLeadMinutes({ premiumRail: true, status: "SCHEDULED", campaignId: "c1" }, undefined)).toBe(BOOSTED_MIN_LEAD_MINUTES);
  });

  it("a new time never adds a hold to SCHEDULED or REJECTED (the server does not re-queue either)", () => {
    for (const status of ["SCHEDULED", "REJECTED"]) {
      expect(inlineRescheduleMinLeadMinutes({ premiumRail: true, status, campaignId: "c2", creatorRequireApproval: true }, brandGated)).toBe(BOOSTED_MIN_LEAD_MINUTES);
    }
  });

  it("off the Boosted rail there is no floor, held or not", () => {
    expect(inlineRescheduleMinLeadMinutes({ ...failed({ creatorRequireApproval: true }), premiumRail: false }, own)).toBe(0);
  });

  it("the never-sent reschedule reads the same predicate", () => {
    const src = readFileSync(join(process.cwd(), "lib/swello/reschedule-never-sent.ts"), "utf8");
    expect(src).toMatch(/const held = rescheduleLeavesHeld\(gate\.campaign, gate\);/);
  });
});
