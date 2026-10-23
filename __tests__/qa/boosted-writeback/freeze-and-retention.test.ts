/**
 * boosted-writeback-06 — THE 3-HOUR FREEZE HAS NO LOWER BOUND, so a boosted post
 * whose slot passed and was never filled by staff (exactly the
 * SHEET_WRITEBACK_OVERDUE population) is frozen FOREVER: the creator can never
 * cancel, move, switch rail or delete it (app/api/posts/[id]/route.ts:1617-1640,
 * :5607-5615 all consult `boostedChangeFrozenFrom`, lib/scheduling/lead-time.ts:140-149).
 * Reproduced on the lane: post bw-overdue-01 (slot 7h past, SHEET_WRITTEN) —
 * PATCH cancel/reschedule/rail and DELETE all 409 with "…goes live at 00:43 ET
 * on 2026-09-05, so it can no longer be cancelled" (scratchpad/qa-hunt/
 * boosted-writeback/out-06.txt). The un-boost path applies a 24h lower bound
 * (UNBOOST_FROZEN_POST_GRACE_MS) — the post-edit path applies none.
 *
 * Also here, as PASSING documentation of two checklist lines:
 *   D10 clip-retention keeps the bytes of a SHEET_WRITTEN row (any age).
 *   D4  two same-platform Instagram targets + two links assign nothing (the
 *       admin attach refuses a second handle per platform per deal, so this is
 *       unreachable through the real door — recorded, not filed).
 */
import { describe, expect, it } from "vitest";
import { boostedChangeFrozenFrom } from "@/lib/scheduling/lead-time";
import { postBlocksClipDeletion } from "@/worker/clip-retention-sweep";
import { assignStaffPostUrls, parseStaffPostUrls } from "@/lib/sheets/handoff-writeback";

const H = 3600e3;

describe("boosted-writeback-06: the boosted change freeze on a slot that already passed", () => {
  it("control — 4h ahead is not frozen, 2h ahead is", () => {
    const now = new Date("2026-09-05T12:00:00Z");
    expect(boostedChangeFrozenFrom({ premiumRail: true, scheduledAt: new Date(now.getTime() + 4 * H) }, now)).toBeNull();
    expect(boostedChangeFrozenFrom({ premiumRail: true, scheduledAt: new Date(now.getTime() + 2 * H) }, now)).not.toBeNull();
  });
  it("a slot 25 hours in the past is no longer 'about to go live' — the creator must get their post back", () => {
    const now = new Date("2026-09-05T12:00:00Z");
    const frozenFrom = boostedChangeFrozenFrom({ premiumRail: true, scheduledAt: new Date(now.getTime() - 25 * H) }, now);
    // INVARIANT: a post nobody posted, a day after its slot, is not frozen.
    // It is — forever — with copy that names a go-live time in the past.
    expect(frozenFrom).toBeNull();
  });
});

describe("D10 (pass): clip retention never deletes under a live handoff", () => {
  it("keeps a SHEET_WRITTEN row's bytes however old the slot is", () => {
    const now = new Date();
    const reason = postBlocksClipDeletion(
      { status: "SCHEDULED", publishHandoff: "SHEET_WRITTEN", creativePhase: null, targets: [{ status: "SCHEDULED", publishedAt: null }], plannedEditRequests: [] },
      now,
    );
    expect(reason).not.toBeNull();
    // and a PUBLISHED one under SHEET_WRITTEN (the crash window) is still kept
    expect(postBlocksClipDeletion(
      { status: "PUBLISHED", publishHandoff: "SHEET_WRITTEN", creativePhase: null, targets: [{ status: "PUBLISHED", publishedAt: new Date(now.getTime() - 30 * 86400e3) }], plannedEditRequests: [] },
      now,
    )).toBe("handoff=SHEET_WRITTEN");
  });
});

describe("D4 (recorded, unreachable through the real door): two IG handles, two links", () => {
  it("assigns nothing when the platform is ambiguous — both targets would settle untracked", () => {
    const targets = [
      { id: "t1", status: "SCHEDULED", connectedAccountId: "a1", platform: "INSTAGRAM", username: "ig_a" },
      { id: "t2", status: "SCHEDULED", connectedAccountId: "a2", platform: "INSTAGRAM", username: "ig_b" },
    ];
    const urls = parseStaffPostUrls("https://www.instagram.com/reel/AAAAAAAAAA1/ https://www.instagram.com/reel/BBBBBBBBBB2/");
    expect(urls).toHaveLength(2);
    expect(assignStaffPostUrls(targets, urls).size).toBe(0);
  });
});
