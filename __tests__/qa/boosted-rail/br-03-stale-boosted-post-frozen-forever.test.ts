/**
 * boosted-rail-03 — boostedChangeFrozenFrom has no lower bound, so a boosted post whose slot passed and
 * was never filled by staff is frozen forever (cancel/reschedule/delete all 409, copy says it "goes live at"
 * a time in the past). The un-boost path applies a 24h grace (UNBOOST_FROZEN_POST_GRACE_MS); the post-edit
 * path does not. Black-box repro: PATCH {status:"CANCELLED"} / DELETE on a SHEET_WRITTEN premium post 30 days
 * past its slot → 409 boosted-freeze-*.
 */
import { describe, it, expect } from "vitest";
import { boostedChangeFrozenFrom, boostedFreezeLockReason } from "@/lib/scheduling/lead-time";
import { UNBOOST_FROZEN_POST_GRACE_MS } from "@/lib/plan/boosted-campaign-billing";

describe("boosted-rail-03: the change freeze must end once staff are past the un-boost grace", () => {
  const now = new Date("2026-09-05T12:00:00Z");
  it("a premium post 30 days past its slot is no longer frozen for the creator", () => {
    const post = { premiumRail: true, scheduledAt: new Date(now.getTime() - 30 * 24 * 3600e3) };
    expect(boostedChangeFrozenFrom(post, now)).toBeNull();
    expect(boostedFreezeLockReason(post, now)).toBeNull();
  });
  it("agrees with the un-boost path's lower bound (slot older than the grace is not frozen)", () => {
    const post = { premiumRail: true, scheduledAt: new Date(now.getTime() - UNBOOST_FROZEN_POST_GRACE_MS - 60e3) };
    expect(boostedChangeFrozenFrom(post, now)).toBeNull();
  });
  it("still freezes inside the window (regression guard for the fix)", () => {
    const post = { premiumRail: true, scheduledAt: new Date(now.getTime() + 2 * 3600e3) };
    expect(boostedChangeFrozenFrom(post, now)).not.toBeNull();
  });
});
