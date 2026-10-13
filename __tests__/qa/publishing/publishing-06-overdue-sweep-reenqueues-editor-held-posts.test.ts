/**
 * publishing-06 — the overdue sweep re-enqueues an editor-held post forever.
 *
 * worker/index.ts:837-849 holds a row whose creativePhase is EDITING (or that
 * carries an unaccepted editedVideoId) and writes a WARN PostLog; the row stays
 * SCHEDULED. lib/posts/recover-scheduled.ts `publishableWhere` (:402-416)
 * spreads NOT_HANDED_OFF_WHERE and NOT_EDIT_GATED_WHERE but has NO editor-hold
 * predicate, so every 60s tick CAS-swaps publishJobId, adds a delay-0 job,
 * writes "Re-enqueued publish job (overdue recovery sweep). Publishing now."
 * and the worker writes "Held: this post is with your editor…" again.
 *
 * Black-box (lane `publishing`, D8): five injected ticks → ten PostLog rows on
 * one post (see the ledger). Three days at an editor ≈ 8,600 rows.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

// The `(..._a: unknown[])` rest params are required, not decoration: the mock
// wrappers below forward with `(...a: unknown[])`, and a spread into a function
// declaring ZERO parameters is TS2556 ("a spread argument must either have a
// tuple type or be passed to a rest parameter"). `findMany` needs none because
// a bare `vi.fn()` is already variadic. No assertion depends on the arguments
// being ignored — every one of these is asserted on via `mocks.<name>.mock.calls`.
const mocks = vi.hoisted(() => ({
  findMany: vi.fn(),
  updateMany: vi.fn(async (..._a: unknown[]) => ({ count: 1 })),
  count: vi.fn(async (..._a: unknown[]) => 0),
  add: vi.fn(async (..._a: unknown[]) => ({ id: "j" })),
}));
vi.mock("@/lib/prisma", () => ({
  prisma: {
    scheduledPost: { findMany: (...a: unknown[]) => mocks.findMany(...a), updateMany: (...a: unknown[]) => mocks.updateMany(...a), count: (...a: unknown[]) => mocks.count(...a) },
    postLog: { create: vi.fn(async () => ({})) },
    systemAlert: { findUnique: vi.fn(async () => null) },
  },
}));
vi.mock("@/lib/queue", () => ({
  postQueue: { add: (...a: unknown[]) => mocks.add(...a) },
  enqueuePostReminder: vi.fn(async () => {}),
}));
vi.mock("@/lib/alerts/record", () => ({ recordAlert: vi.fn(async () => {}), resolveAlert: vi.fn(async () => {}) }));

import { recoverOverdueScheduledPosts } from "@/lib/posts/recover-scheduled";
import { EDITOR_HOLD_PHASE } from "@/lib/posts/editor-hold";

const NOW = Date.parse("2026-09-05T12:00:00Z");

beforeEach(() => {
  vi.clearAllMocks();
  mocks.findMany.mockImplementation(async (args: any) => {
    const sa = args?.where?.scheduledAt ?? {};
    // The recoverable window read returns the editor-held row; every other
    // sample read (ancient/abandoned/targetless) is empty.
    if (sa.lte && sa.gte) {
      // ⛳ THE ROW MUST ACTUALLY CARRY THE HOLD (fixed 2026-09-06). This mock
      // ignores the WHERE, so it stands in for "the DB returned a held row
      // anyway" — the case the second assertion below is about. Without
      // `creativePhase` it was not a held row at all, and no in-loop guard
      // could have recognised it.
      // Held = the named job's claim clock (2026-10-13), not the column.
      return [{ id: "held", publishJobId: "job-held", scheduledAt: new Date(NOW - 5 * 60_000), userId: "u1", videoId: "raw-clips", premiumRail: false, campaignId: "c1", creativePhase: EDITOR_HOLD_PHASE, editClaimDueAt: new Date(NOW + 60 * 60_000) }];
    }
    return [];
  });
});

describe("publishing-06: the sweep must skip rows the worker will only hold", () => {
  it("the recoverable-window WHERE excludes rows out at an editor (job clocks)", async () => {
    await recoverOverdueScheduledPosts(NOW);
    const windowRead = mocks.findMany.mock.calls.map((c) => c[0]).find((a: any) => a?.where?.scheduledAt?.lte && a?.where?.scheduledAt?.gte);
    expect(windowRead).toBeTruthy();
    const where = JSON.stringify(windowRead.where);
    expect(where).toContain("editClaimDueAt");
    expect(where).toContain("editDeliveryDueAt");
  });

  it("does not re-enqueue a row that is out at the editor", async () => {
    await recoverOverdueScheduledPosts(NOW);
    // With a correct predicate the DB would not return the held row at all; with
    // the row returned, a correct sweep must still not mint a job for it.
    expect(mocks.add).not.toHaveBeenCalled();
  });
});
