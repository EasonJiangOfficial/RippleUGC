/**
 * lib/posts/__tests__/edit-gate-sweep.test.ts — THE HALF THAT STOPS A HOLD FROM
 * LOOKING LIKE A DISAPPEARANCE.
 *
 * The owner named two unacceptable outcomes. The first (publishing an unedited,
 * unapproved cut) is proven in `edit-gates.test.ts` and by the sweep exclusion
 * in `recover-scheduled.test.ts`. This file is about the SECOND: a post that
 * silently does not go out is indistinguishable from a post that vanished.
 *
 * What is pinned here:
 *   1. The sweep reads EXACTLY the set the publish path excludes — it derives
 *      its `where` from the same fragment, so "held" and "told about" cannot
 *      describe different rows.
 *   2. A held post produces a notification NAMING the blocking gate.
 *   3. A cleared-but-stale post produces the reschedule prompt instead.
 *   4. THE SWEEP CANNOT PUBLISH ANYTHING. It has no write path to a post row
 *      and no queue access at all — asserted by giving it spies it must never
 *      call.
 *
 * SIMULATION CAVEAT: prisma is fully mocked, so row→bucket matching is asserted
 * STRUCTURALLY (the exact `where` the module sends) plus the verdict→notification
 * plumbing. Whether Postgres matches a given row to that `where` is not
 * exercised here.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const mocks = vi.hoisted(() => ({
  prisma: {
    scheduledPost: {
      findMany: vi.fn(),
      // Present ONLY so the "never writes" assertions below have something to
      // observe. The module must never reach for these.
      update: vi.fn(),
      updateMany: vi.fn(),
      create: vi.fn(),
    },
  },
  notifyCreatorPostHeldByEditGate: vi.fn(),
  notifyCreatorPostHeldByOpenEditRequest: vi.fn(),
  notifyCreatorPostNeedsReschedule: vi.fn(),
}));

vi.mock("@/lib/prisma", () => ({ prisma: mocks.prisma }));
vi.mock("@/lib/editor/notifications", () => ({
  notifyCreatorPostHeldByEditGate: mocks.notifyCreatorPostHeldByEditGate,
  notifyCreatorPostHeldByOpenEditRequest:
    mocks.notifyCreatorPostHeldByOpenEditRequest,
  notifyCreatorPostNeedsReschedule: mocks.notifyCreatorPostNeedsReschedule,
}));

import {
  buildEditGateSweepWhere,
  sweepEditGateHeldPosts,
  EDIT_GATE_SWEEP_BATCH,
  EDIT_GATE_SWEEP_WINDOW_MS,
} from "@/lib/posts/edit-gate-sweep";
import {
  EDIT_GATE,
  EDIT_GATED_WHERE,
  EDIT_GATE_REQUEST_SELECT,
  EDIT_GATE_STALE_GRACE_MS,
} from "@/lib/posts/edit-gates";
import { NOT_HANDED_OFF_WHERE } from "@/lib/scheduling/destination";
import {
  EDIT_HOLD_REQUEST_SELECT,
  OPEN_PAID_EDIT_REQUEST_WHERE,
} from "@/lib/posts/editor-hold";

const NOW = new Date("2026-08-10T09:00:00.000Z").getTime();
const VIDEO = "vid_cut";

function row(
  over: Partial<{
    id: string;
    userId: string;
    status: string;
    videoId: string | null;
    scheduledAt: Date;
    reviewDecidedVideoId: string | null;
    plannedEditRequests: Array<{
      id?: string;
      autoEdit?: boolean;
      status: string;
    }>;
    batchEditRequest: { id: string; autoEdit: boolean; status: string } | null;
  }> = {},
) {
  return {
    id: "post_1",
    userId: "user_1",
    status: "SCHEDULED",
    videoId: VIDEO,
    scheduledAt: new Date(NOW - 60 * 60 * 1000),
    reviewDecidedVideoId: null,
    plannedEditRequests: [{ autoEdit: true, status: "DELIVERED" }],
    batchEditRequest: null,
    ...over,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.prisma.scheduledPost.findMany.mockResolvedValue([]);
  mocks.notifyCreatorPostHeldByEditGate.mockResolvedValue(true);
  mocks.notifyCreatorPostHeldByOpenEditRequest.mockResolvedValue(true);
  mocks.notifyCreatorPostNeedsReschedule.mockResolvedValue(true);
});

// ═══════════════════════════════════════════════════════════════════════════
// THE QUERY
// ═══════════════════════════════════════════════════════════════════════════

describe("the sweep reads exactly the set the publish path excludes", () => {
  it("carries BOTH hold fragments verbatim, under an OR", () => {
    // MOVED (editing-assignment-14): the sweep now selects the UNION of
    // auto-edit-gated rows and rows with an open paid Ripple-pool request, so
    // its relation filter lives under `OR` instead of at the top level — both
    // fragments key `plannedEditRequests` and a spread would silently drop one.
    // Both arms are still compared to the EXPORTED frozen fragments and never
    // retyped, so the "derived, never restated" property this test exists to
    // protect is preserved. If either diverges, a post can be held by one
    // module and unknown to this one — precisely a silent disappearance.
    const where = buildEditGateSweepWhere(NOW) as {
      OR: Array<Record<string, unknown>>;
      plannedEditRequests?: unknown;
    };
    expect(where.OR).toHaveLength(2);
    expect(where.OR[0]).toEqual(EDIT_GATED_WHERE);
    expect(where.OR[1]).toEqual(OPEN_PAID_EDIT_REQUEST_WHERE);
    // …and NOT also at the top level, where it would AND with the OR and
    // narrow the pool arm back out of existence.
    expect(where.plannedEditRequests).toBeUndefined();
  });

  it("covers BOTH holdable statuses — dropping PENDING_APPROVAL would lose the whole G3 audience", () => {
    // A post waiting on approval sits at PENDING_APPROVAL by definition, and
    // the creator whose post is stuck behind an un-clicked review link is the
    // one who most needs to hear about it.
    const where = buildEditGateSweepWhere(NOW) as {
      status: { in: string[] };
    };
    expect([...where.status.in].sort()).toEqual([
      "PENDING_APPROVAL",
      "SCHEDULED",
    ]);
  });

  it("excludes staff-Sheet handoffs — a human owns those rows", () => {
    const where = buildEditGateSweepWhere(NOW) as Record<string, unknown>;
    for (const [k, v] of Object.entries(NOT_HANDED_OFF_WHERE)) {
      expect(where[k]).toEqual(v);
    }
  });

  it("looks only at rows whose moment has genuinely passed, inside a bounded window", () => {
    const where = buildEditGateSweepWhere(NOW) as {
      scheduledAt: { lte: Date; gte: Date };
    };
    expect(where.scheduledAt.lte.getTime()).toBe(NOW - EDIT_GATE_STALE_GRACE_MS);
    expect(where.scheduledAt.gte.getTime()).toBe(NOW - EDIT_GATE_SWEEP_WINDOW_MS);
  });

  it("is batched, and projects every column the gates read", async () => {
    await sweepEditGateHeldPosts(NOW);
    const args = mocks.prisma.scheduledPost.findMany.mock.calls[0][0];
    expect(args.take).toBe(EDIT_GATE_SWEEP_BATCH);
    // The verdict is only as good as the projection: a missing column reads as
    // `undefined` and silently changes the answer.
    for (const col of [
      "id",
      "userId",
      "status",
      "videoId",
      "scheduledAt",
      "reviewDecidedVideoId",
    ]) {
      expect(args.select[col]).toBe(true);
    }
    // MOVED 2026-09-05: `id` joined the projection. The gate half needs
    // `autoEdit`, reason 3 needs `status`, and the creator's per-JOB dedupe key
    // needs `id` — a projection that drops it silences every hold after the
    // first (see `openPaidEditRequestId`, lib/posts/editor-hold.ts).
    expect(args.select.plannedEditRequests.select).toEqual({
      ...EDIT_GATE_REQUEST_SELECT,
      ...EDIT_HOLD_REQUEST_SELECT,
    });
    expect(args.select.plannedEditRequests.select).toEqual({
      autoEdit: true,
      id: true,
      status: true,
    });
    expect(args.select.batchEditRequest.select).toEqual({ autoEdit: true, id: true, status: true });
  });
});

// ═══════════════════════════════════════════════════════════════════════════
// WHAT THE CREATOR IS TOLD
// ═══════════════════════════════════════════════════════════════════════════

describe("a held creator is told WHICH step is blocking", () => {
  it("notifies the non-first delivered batch sibling about its unattached cut", async () => {
    mocks.prisma.scheduledPost.findMany.mockResolvedValue([
      row({ videoId: null, plannedEditRequests: [],
        batchEditRequest: { id: "batch-1", autoEdit: true, status: "DELIVERED" } }),
    ]);
    const result = await sweepEditGateHeldPosts(NOW);
    expect(result.heldByGate.EDIT_ATTACHED).toBe(1);
    expect(mocks.notifyCreatorPostHeldByEditGate).toHaveBeenCalledWith("post_1", "user_1", EDIT_GATE.EDIT_ATTACHED);
  });
  it("names EDIT_DELIVERED when the editor has not handed the cut back", async () => {
    mocks.prisma.scheduledPost.findMany.mockResolvedValue([
      row({
        plannedEditRequests: [{ autoEdit: true, status: "CLAIMED" }],
      }),
    ]);
    const res = await sweepEditGateHeldPosts(NOW);
    expect(mocks.notifyCreatorPostHeldByEditGate).toHaveBeenCalledWith(
      "post_1",
      "user_1",
      EDIT_GATE.EDIT_DELIVERED,
    );
    expect(res.heldByGate.EDIT_DELIVERED).toBe(1);
    expect(res.notified).toBe(1);
    expect(mocks.notifyCreatorPostNeedsReschedule).not.toHaveBeenCalled();
  });

  it("names EDIT_ATTACHED when the cut is delivered but not on the row", async () => {
    mocks.prisma.scheduledPost.findMany.mockResolvedValue([
      row({ videoId: null }),
    ]);
    const res = await sweepEditGateHeldPosts(NOW);
    expect(mocks.notifyCreatorPostHeldByEditGate).toHaveBeenCalledWith(
      "post_1",
      "user_1",
      EDIT_GATE.EDIT_ATTACHED,
    );
    expect(res.heldByGate.EDIT_ATTACHED).toBe(1);
  });

  it("names BRAND_APPROVAL for a post still awaiting a decision", async () => {
    mocks.prisma.scheduledPost.findMany.mockResolvedValue([
      row({ status: "PENDING_APPROVAL" }),
    ]);
    const res = await sweepEditGateHeldPosts(NOW);
    expect(mocks.notifyCreatorPostHeldByEditGate).toHaveBeenCalledWith(
      "post_1",
      "user_1",
      EDIT_GATE.BRAND_APPROVAL,
    );
    expect(res.heldByGate.BRAND_APPROVAL).toBe(1);
  });

  it("asks for a new time once every gate clears — the owner's 'both gates clear' half", async () => {
    mocks.prisma.scheduledPost.findMany.mockResolvedValue([
      row({ reviewDecidedVideoId: VIDEO }),
    ]);
    const res = await sweepEditGateHeldPosts(NOW);
    expect(mocks.notifyCreatorPostNeedsReschedule).toHaveBeenCalledWith(
      "post_1",
      "user_1",
    );
    expect(mocks.notifyCreatorPostHeldByEditGate).not.toHaveBeenCalled();
    expect(res.needingReschedule).toBe(1);
  });

  it("says nothing about a row whose last live request was cancelled mid-flight", async () => {
    // The `where` already excludes these, but a row can change between the read
    // and the evaluation, and a message about a post that is no longer gated
    // would be a lie.
    mocks.prisma.scheduledPost.findMany.mockResolvedValue([
      row({ plannedEditRequests: [{ autoEdit: true, status: "CANCELLED" }] }),
    ]);
    const res = await sweepEditGateHeldPosts(NOW);
    expect(mocks.notifyCreatorPostHeldByEditGate).not.toHaveBeenCalled();
    expect(mocks.notifyCreatorPostNeedsReschedule).not.toHaveBeenCalled();
    expect(res.needingReschedule).toBe(0);
  });

  it("reports each row independently across a mixed batch", async () => {
    mocks.prisma.scheduledPost.findMany.mockResolvedValue([
      row({ id: "a", plannedEditRequests: [{ autoEdit: true, status: "AVAILABLE" }] }),
      row({ id: "b", videoId: null }),
      row({ id: "c", status: "PENDING_APPROVAL" }),
      row({ id: "d", reviewDecidedVideoId: VIDEO }),
    ]);
    const res = await sweepEditGateHeldPosts(NOW);
    expect(res.scanned).toBe(4);
    expect(res.heldByGate).toEqual({
      EDIT_DELIVERED: 1,
      EDIT_ATTACHED: 1,
      BRAND_APPROVAL: 1,
    });
    expect(res.needingReschedule).toBe(1);
    expect(res.notified).toBe(4);
  });

  it("a failed notification is counted but never thrown", async () => {
    // The sweep runs on the worker's 60s tick. A notification failure must not
    // abort the tick or, worse, be mistaken for permission to publish.
    mocks.notifyCreatorPostHeldByEditGate.mockResolvedValue(false);
    mocks.prisma.scheduledPost.findMany.mockResolvedValue([row({ videoId: null })]);
    const res = await sweepEditGateHeldPosts(NOW);
    expect(res.heldByGate.EDIT_ATTACHED).toBe(1);
    expect(res.notified).toBe(0);
  });

  // ═════ THE RIPPLE-POOL ARM (editing-assignment-14) ═════════════════════
  // These rows are NOT auto-edit rows: `evaluateEditGates` answers
  // `applies: false` for every one of them, which is exactly why the old
  // `continue` at the top of the loop left their creators told nothing.

  it("tells a pool creator their post is waiting on Ripple editors", async () => {
    mocks.prisma.scheduledPost.findMany.mockResolvedValue([
      row({ plannedEditRequests: [{ autoEdit: false, status: "CLAIMED" }] }),
    ]);
    const res = await sweepEditGateHeldPosts(NOW);
    expect(mocks.notifyCreatorPostHeldByOpenEditRequest).toHaveBeenCalledTimes(1);
    // MOVED 2026-09-05: a THIRD argument, the holding job's id, because the
    // per-post dedupe key silenced every hold after the first. This fixture
    // projects no `id`, so the call falls back to `null` — the pre-existing
    // per-post key, which is still better than silence. The id-carrying case
    // is the next test.
    expect(mocks.notifyCreatorPostHeldByOpenEditRequest).toHaveBeenCalledWith(
      "post_1",
      "user_1",
      null,
    );
    expect(mocks.notifyCreatorPostHeldByEditGate).not.toHaveBeenCalled();
    expect(mocks.notifyCreatorPostNeedsReschedule).not.toHaveBeenCalled();
    expect(res.heldByOpenEditRequest).toBe(1);
    expect(res.notified).toBe(1);
  });

  it("an AVAILABLE pool request holds and announces exactly as a CLAIMED one does", async () => {
    mocks.prisma.scheduledPost.findMany.mockResolvedValue([
      row({ plannedEditRequests: [{ autoEdit: false, status: "AVAILABLE" }] }),
    ]);
    const res = await sweepEditGateHeldPosts(NOW);
    expect(mocks.notifyCreatorPostHeldByOpenEditRequest).toHaveBeenCalledTimes(1);
    expect(res.heldByOpenEditRequest).toBe(1);
  });

  it("says nothing about a pool row whose only request is DELIVERED or CANCELLED", async () => {
    // DELIVERED hands over to reason 2 of lib/posts/editor-hold.ts on the row
    // itself; CANCELLED refunded the credits. Neither arm of the `where`
    // selects these, and neither branch of the loop speaks about them.
    for (const status of ["DELIVERED", "CANCELLED"]) {
      vi.clearAllMocks();
      mocks.notifyCreatorPostHeldByOpenEditRequest.mockResolvedValue(true);
      mocks.prisma.scheduledPost.findMany.mockResolvedValue([
        row({ plannedEditRequests: [{ autoEdit: false, status }] }),
      ]);
      const res = await sweepEditGateHeldPosts(NOW);
      expect(mocks.notifyCreatorPostHeldByOpenEditRequest).not.toHaveBeenCalled();
      expect(mocks.notifyCreatorPostHeldByEditGate).not.toHaveBeenCalled();
      expect(mocks.notifyCreatorPostNeedsReschedule).not.toHaveBeenCalled();
      expect(res.heldByOpenEditRequest).toBe(0);
    }
  });

  it("a row carrying BOTH takes the gate branch WHILE A GATE BLOCKS", async () => {
    // "Waiting on the editor" is true of both rails, and two messages about one
    // post would read as two different problems.
    //
    // ⚠️ MOVED 2026-09-05 — the title used to say "a row carrying BOTH takes
    // the gate branch", full stop, and the module comment said the same. That
    // is only true while the auto-edit request is UNDELIVERED, which is what
    // this fixture is. Once it DELIVERS and its cut is on the row every gate is
    // clear, and the row belongs to reason 3 — see the next test.
    mocks.prisma.scheduledPost.findMany.mockResolvedValue([
      row({
        plannedEditRequests: [
          { autoEdit: true, status: "CLAIMED" },
          { autoEdit: false, status: "CLAIMED" },
        ],
      }),
    ]);
    const res = await sweepEditGateHeldPosts(NOW);
    expect(mocks.notifyCreatorPostHeldByEditGate).toHaveBeenCalledWith(
      "post_1",
      "user_1",
      EDIT_GATE.EDIT_DELIVERED,
    );
    expect(mocks.notifyCreatorPostHeldByOpenEditRequest).not.toHaveBeenCalled();
    expect(res.heldByGate.EDIT_DELIVERED).toBe(1);
    expect(res.heldByOpenEditRequest).toBe(0);
  });

  it("a failed pool notification is counted as held but never as notified", async () => {
    mocks.notifyCreatorPostHeldByOpenEditRequest.mockResolvedValue(false);
    mocks.prisma.scheduledPost.findMany.mockResolvedValue([
      row({ plannedEditRequests: [{ autoEdit: false, status: "CLAIMED" }] }),
    ]);
    const res = await sweepEditGateHeldPosts(NOW);
    expect(res.heldByOpenEditRequest).toBe(1);
    expect(res.notified).toBe(0);
  });

  it("an empty batch does no work at all", async () => {
    const res = await sweepEditGateHeldPosts(NOW);
    expect(res.scanned).toBe(0);
    expect(mocks.notifyCreatorPostHeldByEditGate).not.toHaveBeenCalled();
    expect(mocks.notifyCreatorPostNeedsReschedule).not.toHaveBeenCalled();
  });
});

// ═══════════════════════════════════════════════════════════════════════════
// THE CEILING — it cannot publish, re-queue, or mutate a post
// ═══════════════════════════════════════════════════════════════════════════

describe("the sweep is read-only about the posts it reports on", () => {
  it("never writes a ScheduledPost, on ANY verdict", async () => {
    // This sweep runs on a timer against the exact set of posts that must NOT
    // publish. The safest thing it can be is read-only about them, and that
    // ceiling is asserted rather than described.
    mocks.prisma.scheduledPost.findMany.mockResolvedValue([
      row({ id: "a", plannedEditRequests: [{ autoEdit: true, status: "AVAILABLE" }] }),
      row({ id: "b", videoId: null }),
      row({ id: "c", status: "PENDING_APPROVAL" }),
      row({ id: "d", reviewDecidedVideoId: VIDEO }),
    ]);
    await sweepEditGateHeldPosts(NOW);
    expect(mocks.prisma.scheduledPost.update).not.toHaveBeenCalled();
    expect(mocks.prisma.scheduledPost.updateMany).not.toHaveBeenCalled();
    expect(mocks.prisma.scheduledPost.create).not.toHaveBeenCalled();
  });

  it("has no queue dependency at all — it cannot enqueue a publish even by accident", async () => {
    // A structural claim, so it is checked structurally: the module's own
    // source names no queue import. (`@/lib/queue` would also drag BullMQ into
    // a file the app can import.)
    const { readFileSync } = await import("node:fs");
    const { join } = await import("node:path");
    const src = readFileSync(
      join(process.cwd(), "lib/posts/edit-gate-sweep.ts"),
      "utf8",
    );
    // STRIP COMMENTS FIRST — this file's own docblock discusses the queue, and
    // a prose mention must never satisfy or fail a source guard.
    const code = src
      .replace(/\/\*[\s\S]*?\*\//g, "")
      .replace(/^\s*\/\/.*$/gm, "");
    expect(code).not.toMatch(/from\s+["']@\/lib\/queue["']/);
    expect(code).not.toMatch(/postQueue/);
    expect(code).not.toMatch(/bullmq/);
  });
});

// ═══════════════════════════════════════════════════════════════════════════
// REASON 3 OUTRANKS THE RESCHEDULE PROMPT (2026-09-05 review)
// ═══════════════════════════════════════════════════════════════════════════

/**
 * The finding: the sweep consulted `hasOpenPaidEditRequest` in ONE of its three
 * branches (`!verdict.applies`). A row whose auto-edit gates are ALL CLEAR — a
 * live request DELIVERED, the cut attached, the approval anchored — but which
 * ALSO carries a SECOND live paid request has verdict
 * `applies: true, blocking: null, needsReschedule: true`, so it fell into the
 * RESCHEDULE branch and the creator was told, verbatim:
 *
 *   "The edit is done and approved, but the time you picked has passed. Choose
 *    a new time and this post will publish then."
 *
 * It will not: `editorHoldReason` holds the same row at the new time, and the
 * worker's publish claim re-asserts the predicate in SQL. The reschedule
 * dedupe key is a permanent per-post key, so the creator is never corrected.
 */
describe("a gate-cleared row with a second live paid job is NOT told to reschedule", () => {
  /** Every gate clear, plus the second job the creator just paid 4 credits for. */
  const bothLive = row({
    plannedEditRequests: [
      { id: "req_auto", autoEdit: true, status: "DELIVERED" },
      { id: "req_pool", autoEdit: false, status: "CLAIMED" },
    ],
  });

  beforeEach(() => {
    mocks.prisma.scheduledPost.findMany.mockResolvedValue([bothLive]);
  });

  it("gets reason 3's message, naming the job that is holding it", async () => {
    const res = await sweepEditGateHeldPosts(NOW);
    expect(mocks.notifyCreatorPostHeldByOpenEditRequest).toHaveBeenCalledWith(
      "post_1",
      "user_1",
      "req_pool",
    );
    expect(res.heldByOpenEditRequest).toBe(1);
  });

  it("is NEVER told 'choose a new time and this post will publish then'", async () => {
    const res = await sweepEditGateHeldPosts(NOW);
    expect(mocks.notifyCreatorPostNeedsReschedule).not.toHaveBeenCalled();
    expect(res.needingReschedule).toBe(0);
  });

  it("gets exactly ONE message, not two", async () => {
    const res = await sweepEditGateHeldPosts(NOW);
    expect(mocks.notifyCreatorPostHeldByEditGate).not.toHaveBeenCalled();
    expect(res.notified).toBe(1);
  });

  it("a gate-cleared row with NO open job still gets the reschedule prompt", async () => {
    // The pre-emption must not swallow the ordinary case: this is the owner's
    // "once both gates clear the user should be asked to reschedule post."
    mocks.prisma.scheduledPost.findMany.mockResolvedValue([
      row({
        plannedEditRequests: [
          { id: "req_auto", autoEdit: true, status: "DELIVERED" },
        ],
      }),
    ]);
    const res = await sweepEditGateHeldPosts(NOW);
    expect(mocks.notifyCreatorPostNeedsReschedule).toHaveBeenCalledWith(
      "post_1",
      "user_1",
    );
    expect(mocks.notifyCreatorPostHeldByOpenEditRequest).not.toHaveBeenCalled();
    expect(res.needingReschedule).toBe(1);
  });
});
