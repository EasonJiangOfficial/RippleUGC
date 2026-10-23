/**
 * lib/scheduling/__tests__/handoff-sweep-exclusion.test.ts
 *
 * ⛔ THE SINGLE MOST DANGEROUS FAILURE MODE IN RIPPLE V2, UNDER TEST.
 *
 * Spec Q4 routes PRO/MAX scheduled posts to a staff-operated Google Sheet: a
 * HUMAN publishes them, and Ripple's own pipeline must never touch them. But
 * `resolvePublishDestination` decides in flight and is invisible to every
 * recovery sweep. `recoverOverdueScheduledPosts` finds ANY overdue SCHEDULED
 * row with a video and at least one target and re-enqueues a publish job for it
 * without consulting that function — so a handed-off post would be dragged back
 * onto the publish queue within ~2 minutes and auto-publish to the platforms,
 * while staff were separately being asked to post it by hand.
 *
 * ═══ WHY THIS TEST EVALUATES THE PREDICATE INSTEAD OF INSPECTING IT ════════
 * The neighbouring `lib/posts/__tests__/recover-scheduled.test.ts` asserts the
 * sweep's `where` objects STRUCTURALLY — it reads back the object the module
 * handed to a mocked Prisma. That is the right tool for most of that file, but
 * it is the wrong tool here: an assertion of the form "the where contains
 * `publishHandoff: null`" is a restatement of the implementation, and it passes
 * just as happily if the clause is present but lands in a query that does not
 * gate the re-enqueue.
 *
 * So this file installs a SMALL REAL EVALUATOR: rows go into an in-memory
 * store, and the mocked `findMany`/`count` actually match the sweep's `where`
 * against them. Two rows are seeded that are IDENTICAL in every respect the
 * sweep cares about — same status, same overdue `scheduledAt`, a video, a
 * target — and differ ONLY in `publishHandoff`. The assertion is behavioural:
 * one is re-enqueued, the other is not, and the publish queue receives exactly
 * one job.
 *
 * Delete `...NOT_HANDED_OFF_WHERE` from `publishableWhere` in
 * `lib/posts/recover-scheduled.ts` and this file goes red naming the post that
 * would have auto-published.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

// ── A row shape carrying only the columns the sweep predicates read ─────────
interface FakeRow {
  id: string;
  status: string;
  scheduledAt: Date;
  publishJobId: string | null;
  videoId: string | null;
  targetCount: number;
  targetConsents?: Array<boolean | null>;
  instagramConsents?: Array<boolean | null>;
  publishHandoff: "SHEET_PENDING" | "SHEET_WRITTEN" | null;
  publishTransport: string | null;
  campaignId: string | null;
  ultraScriptDroppedAt: Date | null;
  script: string | null;
  referenceVideoId: string | null;
  creativePhase: string;
  editClaimDueAt: Date | null;
  editDeliveryDueAt: Date | null;
  /**
   * The editing-marketplace requests raised FROM this planner row
   * (`EditRequest.scheduledPostId`). Empty for every row created any other
   * way — which is every row in production today.
   *
   * Modelled here rather than matched loosely because the auto-edit exclusion
   * (`NOT_EDIT_GATED_WHERE`) is a RELATION filter, and a relation filter that
   * the fake silently ignored would make the sweep look correct while it
   * re-enqueued a post no editor had delivered and no human had approved.
   */
  plannedEditRequests: Array<{ autoEdit: boolean; status: string }>;
  batchEditRequest: { autoEdit: boolean; status: string } | null;
  /**
   * The row OWNER's plan columns — the trial-boundary exclusion
   * (`notTrialLapsedWhere`, lib/posts/trial-hold.ts, 2026-09-06). Owner: *"the
   * posts that are leftover when the trial ends shuoldnt go up and should be
   * paused"*, so the sweep must stop re-enqueueing a paused post.
   *
   * Modelled for the same reason `plannedEditRequests` is: it is a RELATION
   * filter, and a relation filter the fake ignored would make the sweep look
   * correct while it re-enqueued a post the worker pauses on every tick.
   *
   * The default is an ordinary PAYING account, so every pre-existing fixture in
   * this file keeps the verdict it had before the exclusion existed.
   */
  user: {
    adminRole: string | null;
    stripeSubscriptionId: string | null;
    plan: string;
    trialEndsAt: Date | null;
  };
}

const store = vi.hoisted(() => ({ rows: [] as unknown[] }));

/**
 * Evaluate the subset of Prisma `where` syntax these sweep predicates actually
 * use. Deliberately STRICT: an operator this does not understand throws rather
 * than being silently ignored, because a silently-ignored clause is exactly how
 * a matcher lies and lets a broken exclusion look green.
 */
const evaluate = vi.hoisted(() => {
  const matchScalar = (cond: unknown, value: unknown): boolean => {
    if (cond === null) return value === null || value === undefined;
    if (
      typeof cond === "string" ||
      typeof cond === "number" ||
      typeof cond === "boolean"
    ) {
      return value === cond;
    }
    if (cond instanceof Date) {
      return value instanceof Date && value.getTime() === cond.getTime();
    }
    if (typeof cond === "object" && cond !== null) {
      const c = cond as Record<string, unknown>;
      return Object.entries(c).every(([op, operand]) => {
        const asTime = (v: unknown): number =>
          v instanceof Date ? v.getTime() : Number(v);
        switch (op) {
          case "not":
            return operand === null
              ? value !== null && value !== undefined
              : value !== operand;
          case "lte":
            return asTime(value) <= asTime(operand);
          case "lt":
            return asTime(value) < asTime(operand);
          case "gte":
            return asTime(value) >= asTime(operand);
          case "gt":
            return asTime(value) > asTime(operand);
          case "in":
            return (operand as unknown[]).includes(value);
          default:
            throw new Error(`fake prisma: unsupported operator "${op}"`);
        }
      });
    }
    throw new Error(`fake prisma: unsupported condition ${String(cond)}`);
  };

  const matches = (where: Record<string, unknown>, row: FakeRow): boolean =>
    Object.entries(where).every(([key, cond]) => {
      if (key === "NOT") {
        return (Array.isArray(cond) ? cond : [cond]).every((part) => !matches(part as Record<string, unknown>, row));
      }
      if (key === "AND") {
        return (cond as Record<string, unknown>[]).every((c) => matches(c, row));
      }
      if (key === "OR") {
        return (cond as Record<string, unknown>[]).some((c) => matches(c, row));
      }
      if (key === "targets") {
        const t = cond as Record<string, unknown>;
        const mode = "some" in t ? "some" : "none" in t ? "none" : null;
        if (!mode) throw new Error("fake prisma: unsupported targets filter");
        const predicate = t[mode] as Record<string, unknown>;
        const hit = Array.from({ length: row.targetCount }, (_, index) => ({ swelloUseAccountDefaults: row.targetConsents?.[index] ?? null, igFacebookCrosspost: row.instagramConsents?.[index] ?? null })).some(target => {
          const matchTarget = (clause: Record<string, unknown>): boolean => Object.entries(clause).every(([field, value]) => {
            if (field === "OR") return (value as Record<string, unknown>[]).some(matchTarget);
            if (!(field in target)) throw new Error(`fake prisma: unsupported target field "${field}"`);
            return matchScalar(value, target[field as keyof typeof target]);
          });
          return matchTarget(predicate);
        },
        );
        return mode === "some" ? hit : !hit;
      }
      if (key === "plannedEditRequests") {
        // The auto-edit exclusion, evaluated for real. The inner predicate is
        // read from whatever the sweep sent — never assumed — so narrowing it
        // in production changes what this matcher does rather than quietly
        // diverging from it.
        const rel = cond as Record<string, Record<string, unknown>>;
        const mode = "none" in rel ? "none" : "some" in rel ? "some" : null;
        if (!mode) {
          throw new Error("fake prisma: unsupported plannedEditRequests filter");
        }
        const pred = rel[mode];
        const hit = row.plannedEditRequests.some((r) =>
          Object.entries(pred).every(([f, c]) =>
            matchScalar(c, (r as unknown as Record<string, unknown>)[f]),
          ),
        );
        return mode === "none" ? !hit : hit;
      }
      if (key === "batchEditRequest") {
        const rel = cond as Record<string, Record<string, unknown>>;
        const mode = "isNot" in rel ? "isNot" : "is" in rel ? "is" : null;
        if (!mode) throw new Error("fake prisma: unsupported batchEditRequest filter");
        const hit = row.batchEditRequest !== null && Object.entries(rel[mode]).every(([f, c]) =>
          matchScalar(c, (row.batchEditRequest as unknown as Record<string, unknown>)[f]));
        return mode === "isNot" ? !hit : hit;
      }
      if (key === "user") {
        // A to-ONE relation: recurse the same matcher into the owner object, so
        // the trial exclusion's four OR arms are evaluated for real (a
        // subscriber, an ADMIN, no trial marker, a trial still running) rather
        // than waved through.
        return matches(
          cond as Record<string, unknown>,
          row.user as unknown as FakeRow,
        );
      }
      if (!(key in row)) {
        throw new Error(
          `fake prisma: the sweep filtered on "${key}", which this fake row does ` +
            `not model. Add it to FakeRow rather than loosening the matcher.`,
        );
      }
      return matchScalar(cond, (row as unknown as Record<string, unknown>)[key]);
    });

  return { matches };
});

const db = vi.hoisted(() => ({
  scheduledPost: {
    findMany: vi.fn(),
    updateMany: vi.fn(),
    count: vi.fn(),
  },
  postLog: { create: vi.fn().mockResolvedValue({}) },
  systemAlert: { findUnique: vi.fn().mockResolvedValue(null) },
}));
vi.mock("@/lib/prisma", () => ({ prisma: db }));

const queue = vi.hoisted(() => ({
  add: vi.fn().mockResolvedValue({}),
  enqueuePostReminder: vi.fn().mockResolvedValue(undefined),
}));
vi.mock("@/lib/queue", () => ({
  postQueue: { add: queue.add },
  enqueuePostReminder: queue.enqueuePostReminder,
}));

vi.mock("@/lib/alerts/record", () => ({
  recordAlert: vi.fn().mockResolvedValue(undefined),
  resolveAlert: vi.fn().mockResolvedValue(undefined),
}));

import { recoverOverdueScheduledPosts } from "@/lib/posts/recover-scheduled";
import { NOT_HANDED_OFF_WHERE } from "../destination";
import { NOT_EDIT_GATED_WHERE } from "@/lib/posts/edit-gates";

const NOW = new Date("2026-08-01T12:00:00.000Z").getTime();
/** Comfortably past OVERDUE_GRACE_MS (2 min) and inside MAX_OVERDUE_MS (7 d). */
const OVERDUE_AT = new Date(NOW - 30 * 60 * 1000);

function row(over: Partial<FakeRow> & { id: string }): FakeRow {
  return {
    status: "SCHEDULED",
    scheduledAt: OVERDUE_AT,
    publishJobId: `job-${over.id}`,
    videoId: `vid-${over.id}`,
    targetCount: 1,
    publishHandoff: null,
    publishTransport: null,
    campaignId: null,
    ultraScriptDroppedAt: null,
    script: null,
    referenceVideoId: null,
    creativePhase: "NOT_STARTED",
    editClaimDueAt: null, editDeliveryDueAt: null,
    plannedEditRequests: [],
    batchEditRequest: null,
    // A paying subscriber by default — the trial exclusion is inert for them,
    // so every fixture written before it existed behaves exactly as it did.
    user: { adminRole: null, stripeSubscriptionId: "sub_live", plan: "MAX", trialEndsAt: null },
    ...over,
  };
}

function seed(rows: FakeRow[]): void {
  store.rows = rows;
}

beforeEach(() => {
  vi.clearAllMocks();
  store.rows = [];

  db.postLog.create.mockResolvedValue({});
  db.systemAlert.findUnique.mockResolvedValue(null);
  queue.add.mockResolvedValue({});
  queue.enqueuePostReminder.mockResolvedValue(undefined);

  db.scheduledPost.findMany.mockImplementation(
    async (args: { where: Record<string, unknown>; take?: number }) => {
      const hits = (store.rows as FakeRow[]).filter((r) =>
        evaluate.matches(args.where, r),
      );
      return (args.take ? hits.slice(0, args.take) : hits).map((r) => ({
        id: r.id,
        publishJobId: r.publishJobId,
        scheduledAt: r.scheduledAt,
      }));
    },
  );
  db.scheduledPost.count.mockImplementation(
    async (args: { where: Record<string, unknown> }) =>
      (store.rows as FakeRow[]).filter((r) => evaluate.matches(args.where, r))
        .length,
  );
  // The CAS: claim the row only if it still matches, then swap publishJobId.
  db.scheduledPost.updateMany.mockImplementation(
    async (args: { where: Record<string, unknown>; data: Record<string, unknown> }) => {
      const hits = (store.rows as FakeRow[]).filter((r) =>
        evaluate.matches(args.where, r),
      );
      for (const hit of hits) Object.assign(hit, args.data);
      return { count: hits.length };
    },
  );
});

describe("recovery excludes all non-null stored transports", () => {
  it("CAS excludes explicit consent even with null transport, but recovers false/null native targets", async () => {
    seed([row({ id: "consented", targetConsents: [true] }), row({ id: "native-false", targetConsents: [false] }), row({ id: "native-null", targetConsents: [null] })]);
    const result = await recoverOverdueScheduledPosts(NOW);
    expect(result.recoveredIds).toEqual(["native-false", "native-null"]);
    expect(queue.add).toHaveBeenCalledTimes(2);
    expect(db.scheduledPost.updateMany.mock.calls.every(([args]) => args.where.targets.none.OR.some((clause: Record<string, unknown>) => clause.swelloUseAccountDefaults === true))).toBe(true);
  });
  it.each([false, true])("does not queue when Instagram consent %s appears before the claim", async consent => {
    seed([row({ id: "ig-racing" })]);
    const claim = db.scheduledPost.updateMany.getMockImplementation()!;
    db.scheduledPost.updateMany.mockImplementationOnce(async args => {
      Object.assign((store.rows as FakeRow[])[0], { instagramConsents: [consent] });
      return claim(args);
    });
    const result = await recoverOverdueScheduledPosts(NOW);
    expect(result.recoveredIds).toEqual([]);
    expect(queue.add).not.toHaveBeenCalled();
    expect((store.rows as FakeRow[])[0].publishJobId).toBe("job-ig-racing");
  });
  it("does not queue when consent appears after the read but before the claim", async () => {
    seed([row({ id: "racing" })]);
    const claim = db.scheduledPost.updateMany.getMockImplementation()!;
    db.scheduledPost.updateMany.mockImplementationOnce(async args => {
      (store.rows as FakeRow[])[0].targetConsents = [true];
      return claim(args);
    });
    const result = await recoverOverdueScheduledPosts(NOW);
    expect(result.recoveredIds).toEqual([]); expect(queue.add).not.toHaveBeenCalled();
    expect((store.rows as FakeRow[])[0].publishJobId).toBe("job-racing");
  });
  it("queues only legacy rows even with no Sheet marker on Swello rows", async () => {
    seed([row({ id: "legacy" }), row({ id: "swello", publishTransport: "SWELLO" }), row({ id: "unknown", publishTransport: "FUTURE" })]);
    const result = await recoverOverdueScheduledPosts(NOW);
    expect(result.recoveredIds).toEqual(["legacy"]);
    expect(db.scheduledPost.updateMany).toHaveBeenCalledTimes(1);
  });
});

describe("recovery sweep vs. the V2 staff-Sheet handoff", () => {
  it("re-enqueues an ordinary overdue post but NOT an identical handed-off one", async () => {
    // Identical in EVERY field the sweep reads except `publishHandoff`. If the
    // exclusion is missing, both are re-enqueued and this fails on both counts.
    seed([
      row({ id: "lite-post" }),
      row({ id: "pro-handed-off", publishHandoff: "SHEET_PENDING" }),
    ]);

    const result = await recoverOverdueScheduledPosts(NOW);

    expect(result.recoveredIds).toEqual(["lite-post"]);
    expect(result.recoveredIds).not.toContain("pro-handed-off");
    expect(result.reEnqueued).toBe(1);
    expect(result.scanned).toBe(1);

    // The decisive assertion: exactly ONE publish job reached the queue, and it
    // is not the handed-off post's.
    expect(queue.add).toHaveBeenCalledTimes(1);
    const [, payload] = queue.add.mock.calls[0] as [string, { scheduledPostId: string }];
    expect(payload.scheduledPostId).toBe("lite-post");

    // And the handed-off row's publishJobId was never swapped — nothing claimed it.
    const handedOff = (store.rows as FakeRow[]).find((r) => r.id === "pro-handed-off");
    expect(handedOff?.publishJobId).toBe("job-pro-handed-off");
  });

  it("excludes a SHEET_WRITTEN row too, not only SHEET_PENDING", async () => {
    // Both states mean "a human owns this post". Only NULL means "ours".
    seed([row({ id: "written", publishHandoff: "SHEET_WRITTEN" })]);

    const result = await recoverOverdueScheduledPosts(NOW);

    expect(result.reEnqueued).toBe(0);
    expect(queue.add).not.toHaveBeenCalled();
  });

  it("never reports a handed-off post as STRANDED content", async () => {
    // A post handed to staff and sitting past the 7-day floor was never going
    // to auto-publish, by design. Counting it as stranded would page an
    // operator to publish it a SECOND time.
    const ancient = new Date(NOW - 30 * 24 * 60 * 60 * 1000);
    seed([
      row({ id: "ancient-ours", scheduledAt: ancient }),
      row({
        id: "ancient-handed-off",
        scheduledAt: ancient,
        publishHandoff: "SHEET_WRITTEN",
      }),
    ]);

    const result = await recoverOverdueScheduledPosts(NOW);

    expect(result.skippedAncientPublishable).toBe(1);
  });

  it("never reports a handed-off post as TARGETLESS-with-video", async () => {
    seed([
      row({ id: "ours-targetless", targetCount: 0 }),
      row({
        id: "handed-off-targetless",
        targetCount: 0,
        publishHandoff: "SHEET_PENDING",
      }),
    ]);

    const result = await recoverOverdueScheduledPosts(NOW);

    expect(result.skippedTargetlessWithVideo).toBe(1);
  });

  it("changes NOTHING for a world with no handed-off rows (the state today)", async () => {
    // Every row in production today has `publishHandoff = NULL`, as does every
    // LITE/FREE/ADMIN row forever. The exclusion must therefore be a no-op for
    // them — otherwise this unit broke auto-posting for the tier that keeps it.
    seed([row({ id: "a" }), row({ id: "b" }), row({ id: "c" })]);

    const result = await recoverOverdueScheduledPosts(NOW);

    expect(result.reEnqueued).toBe(3);
    expect(result.recoveredIds.sort()).toEqual(["a", "b", "c"]);
    expect(queue.add).toHaveBeenCalledTimes(3);
  });

  it("the shared fragment selects only unclaimed legacy transport rows", async () => {
    // Guards against someone "simplifying" it to e.g. `{ publishHandoff: { not:
    // 'SHEET_WRITTEN' } }`, which would let SHEET_PENDING rows publish — the
    // precise set of rows that are handed off but not yet in the Sheet, i.e.
    // the ones no human knows about.
    expect(NOT_HANDED_OFF_WHERE).toEqual({ publishHandoff: null, publishTransport: null });
    expect(Object.isFrozen(NOT_HANDED_OFF_WHERE)).toBe(true);
  });
});

/**
 * ⛔ THE SECOND EXCLUSION, AND THE ONE WITH A LIVE PATH TO IT.
 *
 * The staff-Sheet exclusion above guards a rail nothing is configured for yet.
 * This one guards a flow that is fully wired, and the danger is sharper because
 * THE OVERDUE SWEEP IS THE ONLY THING THAT EVER PUBLISHES THESE ROWS:
 *
 *   1. The composer's Plan path commits a planner row with targets, a schedule
 *      and NO video, so `canEnqueue` in PATCH /api/posts/[id] mints no publish
 *      job — there is no BullMQ job for the post at all.
 *   2. When the editor delivers, `addDeliveredEditToPlanner` fills `videoId`
 *      with a bare `updateMany` and enqueues nothing either.
 *   3. Two minutes after the scheduled time, this sweep sees (SCHEDULED, past
 *      due, has video, has targets) and re-enqueues.
 *
 * So without `NOT_EDIT_GATED_WHERE`, this sweep is the mechanism by which an
 * auto-edited cut that no editor delivered and no human approved reaches
 * Instagram. Same technique as above: two rows identical in every field the
 * sweep reads, differing ONLY in whether a live auto-edit request points at
 * them, and the assertion is behavioural — one job on the queue, and it is not
 * the gated post's.
 */
describe("recovery sweep vs. the auto-edit publish gates", () => {
  const autoEdit = (status: string) => [{ autoEdit: true, status }];

  it("holds every sibling of a paid batch until cancellation, including a delivered cut", async () => {
    seed([
      row({ id: "batch-claimed", batchEditRequest: { autoEdit: true, status: "CLAIMED" } }),
      row({ id: "batch-delivered", batchEditRequest: { autoEdit: true, status: "DELIVERED" } }),
      row({ id: "batch-cancelled", batchEditRequest: { autoEdit: true, status: "CANCELLED" } }),
    ]);
    const result = await recoverOverdueScheduledPosts(NOW);
    expect(result.recoveredIds).toEqual(["batch-cancelled"]);
    expect(queue.add).toHaveBeenCalledTimes(1);
  });

  it("re-enqueues an ordinary overdue post but NOT an identical auto-edit one", async () => {
    seed([
      row({ id: "plain-post" }),
      row({ id: "auto-edit-post", plannedEditRequests: autoEdit("CLAIMED") }),
    ]);

    const result = await recoverOverdueScheduledPosts(NOW);

    expect(result.recoveredIds).toEqual(["plain-post"]);
    expect(result.reEnqueued).toBe(1);
    expect(queue.add).toHaveBeenCalledTimes(1);
    const [, payload] = queue.add.mock.calls[0] as [string, { scheduledPostId: string }];
    expect(payload.scheduledPostId).toBe("plain-post");

    // Nothing claimed the gated row — its publishJobId was never swapped.
    const gated = (store.rows as FakeRow[]).find((r) => r.id === "auto-edit-post");
    expect(gated?.publishJobId).toBe("job-auto-edit-post");
  });

  it("holds at EVERY stage of the edit — AVAILABLE, CLAIMED and DELIVERED alike", async () => {
    // DELIVERED matters most and is the least obvious: the edit is back, the
    // video is on the row, and the row now looks exactly like an ordinary
    // publishable post. It must STILL not be resurrected at a time that has
    // already gone by — "once both gates clear the user should be asked to
    // reschedule post", not auto-published four hours late.
    seed([
      row({ id: "avail", plannedEditRequests: autoEdit("AVAILABLE") }),
      row({ id: "claimed", plannedEditRequests: autoEdit("CLAIMED") }),
      row({ id: "delivered", plannedEditRequests: autoEdit("DELIVERED") }),
    ]);

    const result = await recoverOverdueScheduledPosts(NOW);

    expect(result.reEnqueued).toBe(0);
    expect(queue.add).not.toHaveBeenCalled();
  });

  it("RELEASES the row once the request is CANCELLED — the anti-stranding exit", async () => {
    // Both Q14 timeouts and a creator withdrawal land on CANCELLED with the
    // credits refunded. No edit is coming, so continuing to hold would strand a
    // paid post on a request nobody will deliver. The Q14 timers are what bound
    // every hold this feature creates.
    seed([row({ id: "cancelled", plannedEditRequests: autoEdit("CANCELLED") })]);

    const result = await recoverOverdueScheduledPosts(NOW);

    expect(result.reEnqueued).toBe(1);
    expect(result.recoveredIds).toEqual(["cancelled"]);
  });

  it("a NON-auto-edit request does not hit the AUTO-EDIT fragment", async () => {
    // ⚠️ MOVED 2026-09-05 (editing-assignment-14). This used to assert that an
    // `autoEdit: false` row is RE-ENQUEUED — "a human edit is not an auto edit,
    // so their post must publish exactly as it does today". That row IS the
    // reported BLOCKER: it is a Ripple-pool job the creator paid 4 credits for,
    // and re-enqueueing it is how the worker came to publish their raw clips.
    //
    // The ruling did not change for THIS fragment — `NOT_EDIT_GATED_WHERE` is
    // still `autoEdit: true` only, and widening it was explicitly REJECTED
    // (DELIVERED is forever, so widening strands every pool post permanently).
    // A SECOND fragment, `NO_OPEN_PAID_EDIT_REQUEST_WHERE`, keeps the pool row
    // off the queue while its job is OPEN and releases on both exits. So the
    // assertion splits: the auto-edit fragment ignores the row, and the
    // open-paid fragment is what excludes it.
    seed([
      row({
        id: "human-edit",
        plannedEditRequests: [{ autoEdit: false, status: "CLAIMED" }],
      }),
    ]);

    const result = await recoverOverdueScheduledPosts(NOW);

    // Held, because a PAID job is out — not because it is an auto-edit row.
    expect(result.reEnqueued).toBe(0);
    expect(queue.add).not.toHaveBeenCalled();
    // The auto-edit fragment genuinely does not see it: flip the status to a
    // closed one and the SAME row publishes, which it could not do if
    // `NOT_EDIT_GATED_WHERE` had been widened to cover `autoEdit: false`.
    vi.clearAllMocks();
    seed([
      row({
        id: "human-edit-done",
        plannedEditRequests: [{ autoEdit: false, status: "DELIVERED" }],
      }),
    ]);
    const after = await recoverOverdueScheduledPosts(NOW);
    expect(after.reEnqueued).toBe(1);
    expect(queue.add).toHaveBeenCalledTimes(1);
  });

  it("one CANCELLED alongside one LIVE request still holds", async () => {
    seed([
      row({
        id: "mixed",
        plannedEditRequests: [
          { autoEdit: true, status: "CANCELLED" },
          { autoEdit: true, status: "CLAIMED" },
        ],
      }),
    ]);

    const result = await recoverOverdueScheduledPosts(NOW);

    expect(result.reEnqueued).toBe(0);
  });

  it("never reports a gated post as STRANDED — 'publish late' is the thing the hold forbids", async () => {
    // The STRANDED alert tells an operator the row needs "a human decision
    // (publish late or cancel)". Paging them about an edit-gated post invites
    // exactly the publish the gate exists to stop, and the decision is the
    // creator's (who has already been notified), not theirs.
    const ancient = new Date(NOW - 30 * 24 * 60 * 60 * 1000);
    seed([
      row({ id: "ancient-plain", scheduledAt: ancient }),
      row({
        id: "ancient-gated",
        scheduledAt: ancient,
        plannedEditRequests: autoEdit("DELIVERED"),
      }),
    ]);

    const result = await recoverOverdueScheduledPosts(NOW);

    expect(result.skippedAncientPublishable).toBe(1);
  });

  it("changes NOTHING for a world with no auto-edit rows (the state today)", async () => {
    // `EditRequest.autoEdit` defaults false and the composer toggle is new, so
    // every existing row has an empty relation. The exclusion must be a total
    // no-op for them, or this unit broke ordinary auto-posting.
    seed([row({ id: "a" }), row({ id: "b" }), row({ id: "c" })]);

    const result = await recoverOverdueScheduledPosts(NOW);

    expect(result.reEnqueued).toBe(3);
    expect(result.recoveredIds.sort()).toEqual(["a", "b", "c"]);
    expect(queue.add).toHaveBeenCalledTimes(3);
  });

  it("the shared fragment is a `none` over live auto-edit requests — nothing broader", async () => {
    // Guards against "simplifying" it to e.g. `{ autoEdit: true }` (which would
    // strand every post whose request was cancelled and refunded) or to a
    // status-free filter (which would hold a post forever).
    expect(NOT_EDIT_GATED_WHERE).toEqual({
      plannedEditRequests: {
        none: { autoEdit: true, status: { not: "CANCELLED" } },
      },
      batchEditRequest: {
        isNot: { autoEdit: true, status: { not: "CANCELLED" } },
      },
    });
    expect(Object.isFrozen(NOT_EDIT_GATED_WHERE)).toBe(true);
  });
});

describe("recovery sweep vs. the trial boundary (owner, 2026-09-06)", () => {
  // *"for the trial ending the posts that are leftover when the trial ends
  // shuoldnt go up and should be paused"*. The publish worker pauses such a
  // row; without the matching exclusion here the sweep re-enqueues it on every
  // ~2-minute tick forever and writes a WARN PostLog into the creator's own
  // Activity list each round trip — the pathology lib/posts/editor-hold.ts
  // documents for its own reason 1.
  const lapsed = {
    adminRole: null,
    stripeSubscriptionId: null,
    plan: "MAX",
    trialEndsAt: new Date(NOW - 24 * 60 * 60 * 1000),
  };

  it("re-enqueues an ordinary overdue post but NOT an identical paused one", async () => {
    // Identical in EVERY field the sweep reads except the owner's trial state.
    seed([row({ id: "paid-post" }), row({ id: "trial-paused", user: lapsed })]);

    const result = await recoverOverdueScheduledPosts(NOW);

    expect(result.recoveredIds).toEqual(["paid-post"]);
    expect(queue.add).toHaveBeenCalledTimes(1);
    const [, payload] = queue.add.mock.calls[0] as [string, { scheduledPostId: string }];
    expect(payload.scheduledPostId).toBe("paid-post");

    // ⛳ AND THE PAUSED ROW IS UNTOUCHED — not cancelled, not failed, not
    // re-dated, not stripped of its video. Its publishJobId was never swapped,
    // so nothing claimed it. "Paused" has to be recoverable, and this is what
    // recoverable looks like at rest.
    const paused = (store.rows as FakeRow[]).find((r) => r.id === "trial-paused")!;
    expect(paused.publishJobId).toBe("job-trial-paused");
    expect(paused.status).toBe("SCHEDULED");
    expect(paused.scheduledAt).toEqual(OVERDUE_AT);
    expect(paused.videoId).toBe("vid-trial-paused");
  });

  it("RESUMES the row the moment the creator subscribes — the anti-stranding exit", async () => {
    // The single write a Stripe checkout makes. No backfill, and nothing had to
    // remember which posts were paused.
    seed([
      row({
        id: "trial-paused",
        user: { ...lapsed, stripeSubscriptionId: "sub_new" },
      }),
    ]);

    const result = await recoverOverdueScheduledPosts(NOW);

    expect(result.recoveredIds).toEqual(["trial-paused"]);
    expect(queue.add).toHaveBeenCalledTimes(1);
  });

  it("a LIVE trial is not paused — the trial is exactly what publishes freely", async () => {
    seed([
      row({
        id: "trialing",
        user: { ...lapsed, trialEndsAt: new Date(NOW + 3 * 24 * 60 * 60 * 1000) },
      }),
    ]);

    const result = await recoverOverdueScheduledPosts(NOW);

    expect(result.recoveredIds).toEqual(["trialing"]);
  });

  it("an ADMIN row carrying a stale trial date is never paused", async () => {
    seed([row({ id: "admin", user: { ...lapsed, plan: "ADMIN" } })]);
    const result = await recoverOverdueScheduledPosts(NOW);
    expect(result.recoveredIds).toEqual(["admin"]);
  });

  it("a real full admin on stored LITE is never paused by stale trial fields", async () => {
    seed([
      row({
        id: "full-admin",
        user: { ...lapsed, adminRole: "ADMIN", plan: "LITE" },
      }),
    ]);
    const result = await recoverOverdueScheduledPosts(NOW);
    expect(result.recoveredIds).toEqual(["full-admin"]);
  });

  it("changes NOTHING for a world with no lapsed-trial rows (the state today)", async () => {
    seed([row({ id: "a" }), row({ id: "b" }), row({ id: "c" })]);
    const result = await recoverOverdueScheduledPosts(NOW);
    expect(result.reEnqueued).toBe(3);
    expect(result.recoveredIds.sort()).toEqual(["a", "b", "c"]);
  });
});
