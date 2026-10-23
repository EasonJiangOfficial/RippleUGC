/**
 * Tests for lib/posts/recover-scheduled.ts — the overdue-SCHEDULED recovery
 * sweep + its CAS-safe re-enqueue helper, plus the worker's "fired too early"
 * timing boundary.
 *
 * The decisive property under test is DOUBLE-POST SAFETY: re-enqueue is a
 * compare-and-swap on publishJobId (`updateMany where { status: SCHEDULED,
 * publishJobId: <observed> }`), and a lost CAS (count 0) MUST enqueue nothing.
 * Combined with the worker's publishJobId-gated publish claim, that makes a
 * duplicate post impossible.
 *
 * The sweep ALSO classifies the videoless/targetless rows it can never publish
 * into two DIFFERENT buckets with different meanings (regression for the bug
 * where they were all mislabeled "abandoned"):
 *   - AWAITING PRODUCTION — Ultra script-drop slots (ultraScriptDroppedAt /
 *     script / reference set) and planner grid slots (campaignId set) are
 *     created videoless + targetless on purpose; footage just hasn't landed.
 *     INFO-logged, never alerted.
 *   - ABANDONED — shells with NONE of those signals. WARN + aggregate alert.
 * And it alerts on ANCIENT (overdue > MAX_OVERDUE_MS) rows with the TRUE count.
 *
 * NOTE (sim-vs-live): prisma is fully mocked, so the awaiting/abandoned/ancient
 * classification is asserted STRUCTURALLY (the exact `where` predicates the
 * module sends) plus the count→result plumbing. Whether Postgres actually
 * matches a given row shape to the right bucket is NOT exercised here — that
 * would need an integration test against a real DB.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const mocks = vi.hoisted(() => ({
  prisma: {
    scheduledPost: { findMany: vi.fn(), updateMany: vi.fn(), count: vi.fn() },
    postLog: { create: vi.fn() },
    // Read by lib/alerts/unchanged-set-suppression.ts (SCHEDULED_SHELLS_ABANDONED
    // unchanged-set suppression). Defaults to "no prior alert row" in beforeEach
    // so every existing skippedAbandoned>0 test keeps firing exactly as before —
    // suppression only kicks in when a test explicitly installs a matching prior
    // row (see the "unchanged-set suppression" describe block below).
    systemAlert: { findUnique: vi.fn() },
  },
  postQueue: { add: vi.fn() },
  enqueuePostReminder: vi.fn(),
  recordAlert: vi.fn(),
  resolveAlert: vi.fn(),
}));

/**
 * The sweep issues findMany reads for: (1) the recoverable window
 * [floor, cutoff]; (2) a bounded ANCIENT-PUBLISHABLE id sample (scheduledAt <
 * floor, bare `lt`, + videoId/targets filter — only read when the publishable
 * count > 0); (3) the ABANDONED sample, now TWO reads — the oldest half
 * (`orderBy: asc`) and the newest half (`orderBy: desc`), both keyed on
 * `campaignId: null`. This helper installs all of them by predicate so tests
 * drive them independently. `ancientSample` is the publishable-ancient sample.
 */
function installFindMany(opts: {
  recoverable?: ReturnType<typeof overdueRow>[];
  /**
   * Legacy id-only ancient-publishable (STRANDED) fixture. Returned for BOTH the
   * oldest and newest reads; a synthetic `scheduledAt` is attached so the
   * age-spread context + the `scheduledAt` select never see undefined.
   */
  ancientSample?: { id: string }[];
  /**
   * Full set of ancient-publishable (STRANDED) rows in the "DB" (id +
   * scheduledAt). When provided, the stranded reads are modeled faithfully (sorted
   * per `orderBy`, sliced by `take`), so oldest-first vs newest-first return
   * DIFFERENT rows — what lets the both-ends stranded sample be exercised for real.
   */
  ancientRows?: { id: string; scheduledAt: Date }[];
  /**
   * Legacy id-only abandoned fixture. Returned for BOTH the oldest and newest
   * abandoned reads; a synthetic `scheduledAt` is attached so the age-spread
   * context + the `scheduledAt` select never see undefined.
   */
  abandonedSample?: { id: string }[];
  /**
   * Full set of abandoned rows in the "DB" (id + scheduledAt). When provided,
   * the abandoned reads are modeled faithfully: the mock sorts by `scheduledAt`
   * per the query's `orderBy` and applies its `take`, exactly as Postgres would —
   * so an oldest-first vs newest-first read returns DIFFERENT rows. This is what
   * lets the both-ends sampling be exercised for real.
   */
  abandonedRows?: { id: string; scheduledAt: Date }[];
  /**
   * Rows with a video but ZERO targets, in the "DB". Modeled faithfully (sorted
   * per `orderBy`, sliced by `take`) so the both-ends sample is exercised for real.
   */
  targetlessRows?: { id: string; scheduledAt: Date }[];
}) {
  // sampleBothEnds now sorts on a two-key orderBy array — [{ scheduledAt },
  // { id }] — so the mock's own ordering direction lookup and the id
  // tiebreaker below must model that array shape, not a single-key object.
  const orderSliced = (
    rows: { id: string; scheduledAt: Date }[],
    args: {
      orderBy?:
        | { scheduledAt?: "asc" | "desc" }
        | { scheduledAt?: "asc" | "desc"; id?: "asc" | "desc" }[];
      take?: number;
    },
  ) => {
    const primaryOrder = Array.isArray(args.orderBy) ? args.orderBy[0] : args.orderBy;
    const dir = primaryOrder?.scheduledAt === "desc" ? "desc" : "asc";
    const sorted = [...rows].sort((a, b) => {
      const scheduledDelta =
        dir === "desc"
          ? b.scheduledAt.getTime() - a.scheduledAt.getTime()
          : a.scheduledAt.getTime() - b.scheduledAt.getTime();
      if (scheduledDelta !== 0) return scheduledDelta;
      // Tiebreaker mirrors the production `id` secondary sort.
      return dir === "desc" ? b.id.localeCompare(a.id) : a.id.localeCompare(b.id);
    });
    return typeof args.take === "number" ? sorted.slice(0, args.take) : sorted;
  };
  mocks.prisma.scheduledPost.findMany.mockImplementation(async (args: {
    where: {
      scheduledAt?: { gte?: Date; lt?: Date };
      campaignId?: unknown;
      targets?: unknown;
    };
    orderBy?:
      | { scheduledAt?: "asc" | "desc" }
      | { scheduledAt?: "asc" | "desc"; id?: "asc" | "desc" }[];
    take?: number;
  }) => {
    const sa = args.where.scheduledAt ?? {};
    // ANCIENT publishable (STRANDED) sample: a bare `lt` floor (no `gte`).
    if (sa.lt !== undefined && sa.gte === undefined) {
      if (opts.ancientRows) return orderSliced(opts.ancientRows, args);
      // Legacy id-only fixture: synthesize a scheduledAt (order-insensitive) and
      // honor `take` so a large fixture can't exceed the cap.
      const legacy = (opts.ancientSample ?? []).map((r, i) => ({
        id: r.id,
        scheduledAt: new Date(NOW - MAX_OVERDUE_MS - (i + 1) * 60 * 1000),
      }));
      return typeof args.take === "number" ? legacy.slice(0, args.take) : legacy;
    }
    // ABANDONED sample: an in-window/ancient shell requiring campaignId = null.
    if (args.where.campaignId === null) {
      if (opts.abandonedRows) return orderSliced(opts.abandonedRows, args);
      // Legacy id-only fixtures: synthesize a scheduledAt (order-insensitive by
      // construction) and honor `take` so a large fixture can't exceed the cap.
      const legacy = (opts.abandonedSample ?? []).map((r, i) => ({
        id: r.id,
        scheduledAt: new Date(NOW - (i + 1) * 60 * 1000),
      }));
      return typeof args.take === "number" ? legacy.slice(0, args.take) : legacy;
    }
    // TARGETLESS-WITH-VIDEO sample: `targets: { none: {} }` over the
    // age-unbounded `lte` window (no `gte: floor`, no `campaignId: null`).
    // Must be checked BEFORE the recoverable fallthrough, whose window is the
    // bounded [floor, cutoff] pair and whose predicate is `targets: { some }`.
    if (args.where.targets !== undefined && sa.gte === undefined) {
      const rows = opts.targetlessRows ?? [];
      return orderSliced(rows, args);
    }
    return opts.recoverable ?? [];
  });
}

/**
 * The sweep issues FOUR count reads, distinguishable by their `where`:
 *   - ANCIENT PUBLISHABLE  → `scheduledAt: { lt }` (bare `lt`) + a top-level `videoId` filter.
 *   - ANCIENT AWAITING     → `scheduledAt: { lt }` (bare `lt`) + an `AND` (unpublishable
 *     OR *and* an active-production marker OR). (Pre-fix this carried a bare `OR` with NO
 *     marker guard — the bug: it lumped genuine abandoned markerless shells in with slots.)
 *   - AWAITING (in-window) → `scheduledAt: { lte, gte }` + an `AND` of (unpublishable OR)
 *     and (marker OR).
 *   - ABANDONED            → top-level `campaignId: null` (+ the other null signals). Its
 *     window is `lte: cutoff` with NO `gte: floor` bound, so it spans in-window AND ancient.
 */
function installCount(opts: {
  ancientPublishable?: number;
  ancientAwaiting?: number;
  awaiting?: number;
  /** In-window abandoned (scheduledAt within [floor, cutoff]). */
  abandoned?: number;
  /**
   * Ancient abandoned (scheduledAt < floor). Only counted once the abandoned
   * window drops its `gte: floor` bound — this models a markerless shell that
   * aged past the floor. Reverting the widening (restoring `gte: floor`) makes
   * the mock drop these, exactly as real Postgres would.
   */
  abandonedAncient?: number;
  /**
   * SCHEDULED rows with a video attached but ZERO targets — a FINISHED video
   * with no destination account. Neither sweeper can heal it
   * (`recoverOverdueScheduledPosts` requires `targets: { some: {} }`;
   * `recoverDriveTargetlessShells` requires `video.driveFileId != null`), so it
   * needs its own WARN bucket rather than being mislabeled "awaiting footage".
   */
  targetlessWithVideo?: number;
}) {
  mocks.prisma.scheduledPost.count.mockImplementation(async (args: {
    where: {
      scheduledAt?: { gte?: Date; lt?: Date; lte?: Date };
      AND?: unknown;
      OR?: unknown;
      videoId?: unknown;
      targets?: unknown;
      campaignId?: unknown;
    };
  }) => {
    const w = args.where ?? {};
    const sa = w.scheduledAt ?? {};
    // ANCIENT — a bare `lt` floor (no `gte`). Split by publishability/marker:
    //   - publishable → carries a top-level `videoId` filter → opts.ancientPublishable
    //   - awaiting    → carries an `AND` (unpublishable AND a marker present) OR, on
    //     the pre-fix code, a bare `OR` (unpublishable, NO marker) → opts.ancientAwaiting
    //   - NEITHER     → a bare `lt` with NO publishability/marker predicate matches
    //     ALL ancient rows (real-DB semantics): exactly what a mutation dropping the
    //     predicate collapses to, so it returns the COMBINED ancient total and a
    //     mixed-fixture test flips red.
    if (sa.lt !== undefined && sa.gte === undefined) {
      if (w.videoId !== undefined) return opts.ancientPublishable ?? 0;
      if (w.AND !== undefined || w.OR !== undefined) return opts.ancientAwaiting ?? 0;
      return (
        (opts.ancientPublishable ?? 0) +
        (opts.ancientAwaiting ?? 0) +
        (opts.abandonedAncient ?? 0)
      );
    }
    // IN-WINDOW AWAITING — an `AND` with the [floor, cutoff] window (gte present).
    if (w.AND !== undefined) return opts.awaiting ?? 0;
    // ABANDONED — top-level `campaignId: null`, window `lte: cutoff`. A lower
    // `gte: floor` bound (the pre-fix code, or the mandatory self-mutation)
    // EXCLUDES the ancient rows, exactly as real Postgres would — so reverting the
    // widening drops `abandonedAncient` and the ancient-abandoned alert flips to
    // RESOLVED purely because the row aged. THAT is the bug under test.
    if (w.campaignId === null) {
      const inWindow = opts.abandoned ?? 0;
      const ancient = opts.abandonedAncient ?? 0;
      return sa.gte !== undefined ? inWindow : inWindow + ancient;
    }
    // TARGETLESS-WITH-VIDEO — `videoId: { not: null }` + `targets: { none: {} }`
    // over the age-unbounded `lte: cutoff` window (no `gte: floor`, same
    // rationale as ABANDONED: a row whose only defect is a missing destination
    // account stays broken as it ages, so its alert must not self-resolve).
    // Discriminated by a top-level `videoId` filter on a NON-bare-`lt` window.
    if (w.videoId !== undefined && w.targets !== undefined) {
      return opts.targetlessWithVideo ?? 0;
    }
    return 0;
  });
}

vi.mock("@/lib/prisma", () => ({ prisma: mocks.prisma }));
vi.mock("@/lib/queue", () => ({
  postQueue: mocks.postQueue,
  enqueuePostReminder: mocks.enqueuePostReminder,
}));
// record.ts pulls in prisma + redis (throttle/redact); mock recordAlert/
// resolveAlert so the sweep's alert calls are observable without a DB.
// computeFingerprint is kept REAL (imported via vi.importActual) — it's a
// pure sha256 helper with no IO, and lib/alerts/unchanged-set-suppression.ts
// (imported for real below) calls it directly.
vi.mock("@/lib/alerts/record", async () => {
  const actual = await vi.importActual<typeof import("@/lib/alerts/record")>(
    "@/lib/alerts/record",
  );
  return {
    ...actual,
    recordAlert: mocks.recordAlert,
    resolveAlert: mocks.resolveAlert,
  };
});

import {
  reEnqueueScheduledPublish,
  recoverOverdueScheduledPosts,
  sampleBothEnds,
  OVERDUE_GRACE_MS,
  MAX_OVERDUE_MS,
  EARLY_REENQUEUE_BUFFER_MS,
  hasActiveProductionMarker,
} from "@/lib/posts/recover-scheduled";
import { ALERT_SOURCES, ALERT_CODES } from "@/lib/alerts/registry";
import { hasEditingWorkMarker } from "@/lib/posts/active-production-marker";
import { hashIdSet } from "@/lib/alerts/unchanged-set-suppression";
import { NOT_EDIT_GATED_WHERE } from "@/lib/posts/edit-gates";
import {
  NO_OPEN_PAID_EDIT_REQUEST_WHERE,
  NOT_OUT_AT_EDITOR_WHERE,
} from "@/lib/posts/editor-hold";
import { notTrialLapsedWhere } from "@/lib/posts/trial-hold";

const NOW = new Date("2026-06-13T12:00:00.000Z").getTime();

beforeEach(() => {
  vi.clearAllMocks();
  mocks.prisma.scheduledPost.updateMany.mockResolvedValue({ count: 1 });
  mocks.prisma.scheduledPost.findMany.mockResolvedValue([]);
  mocks.prisma.scheduledPost.count.mockResolvedValue(0);
  mocks.prisma.postLog.create.mockResolvedValue({});
  // No prior alert row by default — the unchanged-set suppression check
  // (SCHEDULED_SHELLS_ABANDONED) always proceeds unless a test installs a
  // matching prior row (see the "unchanged-set suppression" tests below).
  mocks.prisma.systemAlert.findUnique.mockResolvedValue(null);
  mocks.postQueue.add.mockResolvedValue({});
  mocks.enqueuePostReminder.mockResolvedValue(undefined);
  mocks.recordAlert.mockResolvedValue(undefined);
  mocks.resolveAlert.mockResolvedValue(0);
});

// ─── reEnqueueScheduledPublish — the CAS-safe primitive ─────────────────────

describe("reEnqueueScheduledPublish", () => {
  it("claims via a CAS on (status SCHEDULED, the observed publishJobId) and enqueues a fresh job", async () => {
    const scheduledAt = new Date(NOW - 10 * 60 * 1000); // 10 min overdue
    const won = await reEnqueueScheduledPublish({
      postId: "p1",
      expectedPublishJobId: "old-job-1",
      scheduledAt,
      now: NOW,
      reason: "overdue recovery sweep",
    });

    expect(won).toBe(true);
    const cas = mocks.prisma.scheduledPost.updateMany.mock.calls[0][0];
    expect(cas.where).toEqual({
      id: "p1",
      status: "SCHEDULED",
      publishJobId: "old-job-1",
      publishTransport: null,
      targets: { none: { OR: [{ swelloUseAccountDefaults: true }, { igFacebookCrosspost: { not: null } }] } },
    });
    const newJobId = cas.data.publishJobId;
    expect(newJobId).toBe(`post-p1-recover-${NOW}`);

    // Enqueues the publish job under the NEW id (so the old job goes stale).
    expect(mocks.postQueue.add).toHaveBeenCalledTimes(1);
    const [name, data, opts] = mocks.postQueue.add.mock.calls[0];
    expect(name).toBe("publish-post");
    expect(data).toEqual({ scheduledPostId: "p1" });
    expect(opts.jobId).toBe(newJobId);
    expect(opts.delay).toBe(0); // already overdue → fire now
  });

  it("CAS on a NULL publishJobId row (phantom/never-enqueued) is supported", async () => {
    await reEnqueueScheduledPublish({
      postId: "p2",
      expectedPublishJobId: null,
      scheduledAt: new Date(NOW - 5 * 60 * 1000),
      now: NOW,
      reason: "overdue recovery sweep",
    });
    expect(mocks.prisma.scheduledPost.updateMany.mock.calls[0][0].where.publishJobId).toBeNull();
  });

  it("LOST CAS (count 0 — another tick/worker already moved it) enqueues NOTHING and returns false", async () => {
    mocks.prisma.scheduledPost.updateMany.mockResolvedValue({ count: 0 });
    const won = await reEnqueueScheduledPublish({
      postId: "p1",
      expectedPublishJobId: "old-job-1",
      scheduledAt: new Date(NOW - 10 * 60 * 1000),
      now: NOW,
      reason: "overdue recovery sweep",
    });
    expect(won).toBe(false);
    expect(mocks.postQueue.add).not.toHaveBeenCalled();
    expect(mocks.enqueuePostReminder).not.toHaveBeenCalled();
  });

  it("a FUTURE scheduledAt enqueues with delay = scheduledAt - now (re-enqueue for the correct time)", async () => {
    const scheduledAt = new Date(NOW + 30 * 60 * 1000); // 30 min out
    await reEnqueueScheduledPublish({
      postId: "p3",
      expectedPublishJobId: "old-job-3",
      scheduledAt,
      now: NOW,
      reason: "publish job fired before scheduledAt",
    });
    expect(mocks.postQueue.add.mock.calls[0][2].delay).toBe(30 * 60 * 1000);
    // The warm-up reminder is re-armed for the corrected time.
    expect(mocks.enqueuePostReminder).toHaveBeenCalledWith("p3", scheduledAt, NOW);
  });

  it("a queue add never throws away the claim — reminder failure is swallowed", async () => {
    mocks.enqueuePostReminder.mockRejectedValue(new Error("redis blip"));
    const won = await reEnqueueScheduledPublish({
      postId: "p4",
      expectedPublishJobId: "j",
      scheduledAt: new Date(NOW - 60_000),
      now: NOW,
      reason: "overdue recovery sweep",
    });
    expect(won).toBe(true);
  });
});

// ─── recoverOverdueScheduledPosts — the sweep ───────────────────────────────

function overdueRow(id: string, minutesOverdue: number, publishJobId: string | null = `job-${id}`) {
  return {
    id,
    publishJobId,
    scheduledAt: new Date(NOW - minutesOverdue * 60 * 1000),
  };
}

/** Ids for a bounded sample, "s0".."s{n-1}". */
function sampleIds(n: number): { id: string }[] {
  return Array.from({ length: n }, (_, i) => ({ id: `s${i}` }));
}

describe("recoverOverdueScheduledPosts", () => {
  it("queries the RECOVERABLE window [floor, cutoff] at the DB level (ancient rows can't occupy the cap), oldest first, capped", async () => {
    await recoverOverdueScheduledPosts(NOW);
    const q = mocks.prisma.scheduledPost.findMany.mock.calls[0][0];
    expect(q.where.status).toBe("SCHEDULED");
    // Upper bound: past the grace window.
    expect(q.where.scheduledAt.lte).toEqual(new Date(NOW - OVERDUE_GRACE_MS));
    // Lower bound (the starvation fix): ancient rows are excluded by the query,
    // not by an in-loop filter, so they never fill the SWEEP_BATCH cap.
    expect(q.where.scheduledAt.gte).toEqual(new Date(NOW - MAX_OVERDUE_MS));
    expect(q.orderBy).toEqual({ scheduledAt: "asc" });
    expect(typeof q.take).toBe("number");
  });

  it("only re-enqueues PUBLISHABLE posts — the query requires a video AND >=1 target (no looping on empty shells)", async () => {
    await recoverOverdueScheduledPosts(NOW);
    const q = mocks.prisma.scheduledPost.findMany.mock.calls[0][0];
    expect(q.where.videoId).toEqual({ not: null });
    expect(q.where.targets).toEqual({ some: {} });
  });

  it("re-enqueues every overdue row and reports the ids", async () => {
    installFindMany({ recoverable: [overdueRow("a", 15), overdueRow("b", 90)] });
    const res = await recoverOverdueScheduledPosts(NOW);
    expect(res.scanned).toBe(2);
    expect(res.reEnqueued).toBe(2);
    expect(res.recoveredIds).toEqual(["a", "b"]);
    expect(mocks.postQueue.add).toHaveBeenCalledTimes(2);
  });

  it("a normal overdue post (video + targets) is re-enqueued EXACTLY once", async () => {
    installFindMany({ recoverable: [overdueRow("normal", 20)] });
    const res = await recoverOverdueScheduledPosts(NOW);
    expect(res.reEnqueued).toBe(1);
    expect(mocks.postQueue.add).toHaveBeenCalledTimes(1);
    // The single publishable row's publish job is enqueued once, under one id.
    expect(mocks.postQueue.add.mock.calls[0][0]).toBe("publish-post");
    expect(mocks.postQueue.add.mock.calls[0][1]).toEqual({ scheduledPostId: "normal" });
  });

  it("a LOST CAS on a row is not counted as re-enqueued", async () => {
    installFindMany({ recoverable: [overdueRow("a", 15), overdueRow("b", 20)] });
    mocks.prisma.scheduledPost.updateMany
      .mockResolvedValueOnce({ count: 1 }) // a wins
      .mockResolvedValueOnce({ count: 0 }); // b lost (a concurrent tick took it)
    const res = await recoverOverdueScheduledPosts(NOW);
    expect(res.reEnqueued).toBe(1);
    expect(res.recoveredIds).toEqual(["a"]);
  });

  // ── Discriminator: awaiting-production vs abandoned (the bug) ──────────────

  it("splits unpublishable shells into TWO buckets — the awaiting-production query keys on active-production signals, the abandoned query requires ALL of them absent", async () => {
    await recoverOverdueScheduledPosts(NOW);

    // IN-WINDOW AWAITING-PRODUCTION count: (videoless OR targetless) AND (any
    // signal). Both the in-window AND the ancient awaiting queries now carry a
    // top-level `AND`, so disambiguate on the in-window `gte: floor` bound (ancient
    // has a bare `lt` with no `gte`).
    const awaitingCall = mocks.prisma.scheduledPost.count.mock.calls.find(
      (c) => c[0].where.AND !== undefined && c[0].where.scheduledAt?.gte !== undefined,
    );
    expect(awaitingCall).toBeDefined();
    const awaiting = awaitingCall![0].where;
    expect(awaiting.status).toBe("SCHEDULED");
    expect(awaiting.scheduledAt).toEqual({
      lte: new Date(NOW - OVERDUE_GRACE_MS),
      gte: new Date(NOW - MAX_OVERDUE_MS),
    });
    // First AND clause = the unpublishability predicate: `videoId: null` ALONE.
    // It is NOT `OR [videoId null, targets none]` — that also swallowed rows whose
    // footage HAD landed but had no destination account, and then INFO-logged them
    // as "awaiting footage … no video/targets yet" (false, and silent). Those rows
    // are owned by the SCHEDULED_POSTS_TARGETLESS bucket.
    expect(awaiting.AND[0]).toEqual({ videoId: null });
    // Second AND clause = the active-production signals. An Ultra script-drop
    // row (ultraScriptDroppedAt set + script set) matches via those; a planner
    // grid slot (campaignId set) matches via campaignId.
    expect(awaiting.AND[1]).toEqual({
      OR: [
        { campaignId: { not: null } },
        { ultraScriptDroppedAt: { not: null } },
        { script: { not: null } },
        { referenceVideoId: { not: null } },
        // A creator who dragged the row into FILMING/EDITING/FEEDBACK has given
        // the clearest possible sign of active production. Only the worker
        // writes POSTED/ERROR; every other phase value is human-set.
        { creativePhase: { not: "NOT_STARTED" } },
        { editorState: { not: "NOT_STARTED" } },
        { editedVideoId: { not: null } },
        { editedByUserId: { not: null } },
        { editStartedAt: { not: null } },
        { editAssets: { some: {} } },
        { editDeliveries: { some: {} } },
        { revisionEvents: { some: {} } },
        { editBreaks: { some: {} } },
        { plannedEditRequests: { some: {} } },
        { batchEditRequestId: { not: null } },
        { editTask: { isNot: null } },
        { editClaimDueAt: { not: null } },
        { editDeliveryDueAt: { not: null } },
      ],
    });

    // ABANDONED count: (videoless OR targetless) AND every signal ABSENT.
    const abandonedCall = mocks.prisma.scheduledPost.count.mock.calls.find(
      (c) => c[0].where.campaignId === null,
    );
    expect(abandonedCall).toBeDefined();
    const abandoned = abandonedCall![0].where;
    // An ABANDONED partial-create is an EMPTY shell: `videoId: null`, no OR. A row
    // holding a real finished video belongs to SCHEDULED_POSTS_TARGETLESS instead.
    expect(abandoned.videoId).toBeNull();
    expect(abandoned.OR).toBeUndefined();
    expect(abandoned.campaignId).toBeNull();
    expect(abandoned.ultraScriptDroppedAt).toBeNull();
    expect(abandoned.script).toBeNull();
    expect(abandoned.referenceVideoId).toBeNull();
  });

  it("the abandoned bucket requires creativePhase NOT_STARTED — a row a creator moved to FILMING/EDITING/FEEDBACK is never called abandoned", async () => {
    // PRODUCTION EVIDENCE (2026-07-26): SCHEDULED_SHELLS_ABANDONED was firing on
    // 7 rows; 5 of them sat in creativePhase FILMING (3) or FEEDBACK (2). That
    // column is written ONLY by a human (the planner's phase dropdown/drag, or an
    // explicit creativePhase on POST /api/posts/draft) — the worker writes just
    // POSTED on full publish and ERROR on partial. So the alert's own claim,
    // "no sign of active production", was false for 5 of its 7 members.
    //
    // Without `creativePhase: "NOT_STARTED"` in this predicate the bucket claims
    // every one of those rows — and scripts/cleanup-abandoned-shells.ts reuses
    // the same predicate as the CAS guard on a write that flips them to
    // CANCELLED, so the false positive is not merely noisy, it is destructive.
    //
    // A non-zero abandoned count is required for the alert's SAMPLE reads to be
    // issued at all — with zero the second half of this test would pass
    // vacuously.
    installCount({ abandoned: 1, awaiting: 0 });
    installFindMany({ abandonedSample: sampleIds(1) });
    await recoverOverdueScheduledPosts(NOW);

    const abandonedCall = mocks.prisma.scheduledPost.count.mock.calls.find(
      (c) => c[0].where.campaignId === null,
    );
    expect(abandonedCall).toBeDefined();
    expect(abandonedCall![0].where.creativePhase).toBe("NOT_STARTED");

    // And the SAMPLE reads that build the alert's id list must be scoped
    // identically — a sample wider than the count would name rows the count
    // never included.
    const abandonedSampleReads = mocks.prisma.scheduledPost.findMany.mock.calls.filter(
      (c) => c[0].where.campaignId === null,
    );
    expect(abandonedSampleReads.length).toBeGreaterThan(0);
    for (const [c] of abandonedSampleReads) {
      expect(c.where.creativePhase).toBe("NOT_STARTED");
    }
  });

  it("an Ultra script-drop-shaped row (videoless/targetless, ultraScriptDroppedAt+script set, overdue in-window) is NOT re-enqueued and is counted as AWAITING PRODUCTION, not abandoned", async () => {
    // The recoverable query excludes it (videoId null) → never re-enqueued. The
    // awaiting count sees it (matched by ultraScriptDroppedAt/script); abandoned
    // does not.
    installFindMany({ recoverable: [] });
    installCount({ awaiting: 1, abandoned: 0 });
    const res = await recoverOverdueScheduledPosts(NOW);

    expect(res.reEnqueued).toBe(0);
    expect(mocks.postQueue.add).not.toHaveBeenCalled();
    expect(res.skippedAwaitingProduction).toBe(1);
    expect(res.skippedAbandoned).toBe(0);
    // Awaiting rows are EXPECTED — never alerted.
    expect(mocks.recordAlert).not.toHaveBeenCalled();
  });

  it("a planner grid slot (campaignId set, empty description, videoless/targetless) is counted as AWAITING PRODUCTION, not abandoned", async () => {
    // Same runtime path as the Ultra case (both land in the awaiting count);
    // the where-shape test above proves campaignId is the signal that catches a
    // planner grid slot.
    installCount({ awaiting: 3, abandoned: 0 });
    const res = await recoverOverdueScheduledPosts(NOW);
    expect(res.skippedAwaitingProduction).toBe(3);
    expect(res.skippedAbandoned).toBe(0);
    expect(mocks.recordAlert).not.toHaveBeenCalled();
  });

  it("a genuinely-empty shell (no campaign, script, ultra provenance, reference) IS counted as abandoned and fires ONE aggregate WARN alert", async () => {
    installCount({ abandoned: 4, awaiting: 0 });
    installFindMany({ abandonedSample: sampleIds(4) });
    const res = await recoverOverdueScheduledPosts(NOW);

    expect(res.skippedAbandoned).toBe(4);
    expect(res.skippedAwaitingProduction).toBe(0);

    const abandonedAlerts = mocks.recordAlert.mock.calls.filter(
      (c) => c[0].code === ALERT_CODES.SCHEDULED_SHELLS_ABANDONED,
    );
    expect(abandonedAlerts).toHaveLength(1);
    const alert = abandonedAlerts[0][0];
    expect(alert.severity).toBe("WARN");
    expect(alert.source).toBe(ALERT_SOURCES.CRON_SCHEDULED_RECOVERY);
    expect(alert.context.count).toBe(4);
    expect(alert.context.sampleIds).toEqual(["s0", "s1", "s2", "s3"]);
  });

  it("does NOT re-enqueue abandoned shells even when a publishable row is also present", async () => {
    installFindMany({ recoverable: [overdueRow("ok", 20)], abandonedSample: sampleIds(2) });
    installCount({ abandoned: 2, awaiting: 0 });
    const res = await recoverOverdueScheduledPosts(NOW);
    expect(res.reEnqueued).toBe(1); // only the publishable row
    expect(res.skippedAbandoned).toBe(2);
    expect(mocks.postQueue.add).toHaveBeenCalledTimes(1);
  });

  // ── The aged-out-abandoned bug: the alert must track the ROW, not its age ───
  //
  // Before this fix the abandoned COUNT was clamped to [floor, cutoff]. A genuine
  // markerless shell that crossed the MAX_OVERDUE_MS floor left that window, so
  // `skippedAbandoned` dropped to 0 and the `else` branch fired resolveAlert — the
  // alert flipped to RESOLVED purely because the broken row got OLDER, while the
  // row was still there and still broken. It then landed in the ancient
  // awaiting-production bucket (INFO, never alerted) and was never surfaced again.

  it("REGRESSION (aged-out abandoned): a markerless videoless/targetless shell that aged PAST the floor (now-8d) still fires the ABANDONED alert and is NOT resolved — the alert must not flip to RESOLVED just because the row got old", async () => {
    // now-8d is genuinely ancient (below the 7d floor) — guard the premise.
    expect(8 * 24 * 60 * 60 * 1000).toBeGreaterThan(MAX_OVERDUE_MS);
    // One markerless shell, ancient (below the floor); nothing in-window.
    installCount({
      abandoned: 0,
      abandonedAncient: 1,
      awaiting: 0,
      ancientPublishable: 0,
      ancientAwaiting: 0,
    });
    installFindMany({ recoverable: [], abandonedSample: [{ id: "aband-anc-1" }] });

    const res = await recoverOverdueScheduledPosts(NOW);

    // The widened abandoned window (lte cutoff, NO floor) claims the ancient row.
    expect(res.skippedAbandoned).toBe(1);
    // And it is NOT double-counted as awaiting-production (that bucket now needs a
    // marker; this row has none).
    expect(res.skippedAncientAwaitingProduction).toBe(0);

    const abandonedAlerts = mocks.recordAlert.mock.calls.filter(
      (c) => c[0].code === ALERT_CODES.SCHEDULED_SHELLS_ABANDONED,
    );
    expect(abandonedAlerts).toHaveLength(1);
    expect(abandonedAlerts[0][0].severity).toBe("WARN");
    expect(abandonedAlerts[0][0].context.count).toBe(1);
    expect(abandonedAlerts[0][0].context.sampleIds).toEqual(["aband-anc-1"]);

    // The decisive assertion: the abandoned incident must NOT be resolved while
    // the row still exists. (On the pre-fix code this is exactly what happened.)
    const resolvedAbandoned = mocks.resolveAlert.mock.calls.filter(
      (c) => c[0].code === ALERT_CODES.SCHEDULED_SHELLS_ABANDONED,
    );
    expect(resolvedAbandoned).toHaveLength(0);
  });

  it("the ABANDONED count + its id sample span in-window AND ancient — their `scheduledAt` window is `{ lte: cutoff }` with NO `gte: floor` bound", async () => {
    installCount({ abandoned: 1 });
    installFindMany({ abandonedSample: sampleIds(1) });
    await recoverOverdueScheduledPosts(NOW);
    const cutoff = new Date(NOW - OVERDUE_GRACE_MS);

    const abandonedCountCall = mocks.prisma.scheduledPost.count.mock.calls.find(
      (c) => c[0].where.campaignId === null,
    );
    expect(abandonedCountCall).toBeDefined();
    expect(abandonedCountCall![0].where.scheduledAt).toEqual({ lte: cutoff });
    expect(abandonedCountCall![0].where.scheduledAt.gte).toBeUndefined();

    // The SAMPLE is now TWO reads — oldest-first and newest-first — BOTH using the
    // SAME widened window as the COUNT (or sample+count disagree once a row is
    // ancient), with `take`s that sum to ALERT_SAMPLE_IDS.
    const abandonedSampleCalls = mocks.prisma.scheduledPost.findMany.mock.calls.filter(
      (c) => c[0].where.campaignId === null,
    );
    expect(abandonedSampleCalls).toHaveLength(2);
    for (const [c] of abandonedSampleCalls) {
      expect(c.where.scheduledAt).toEqual({ lte: cutoff });
      expect(c.where.scheduledAt.gte).toBeUndefined();
      expect(c.select).toEqual({ id: true, scheduledAt: true });
    }
    const oldestRead = abandonedSampleCalls.find(
      (c) => c[0].orderBy?.[0]?.scheduledAt === "asc",
    );
    const newestRead = abandonedSampleCalls.find(
      (c) => c[0].orderBy?.[0]?.scheduledAt === "desc",
    );
    expect(oldestRead).toBeDefined();
    expect(newestRead).toBeDefined();
    // Deterministic-tiebreaker regression (PR #783 finding): with tied
    // scheduledAt values, an orderBy on scheduledAt alone lets Postgres return
    // tied rows in unstable order tick-to-tick, churning the sampled id set
    // and defeating the unchanged-set suppression fingerprint. `id` must be a
    // secondary sort key on BOTH the oldest-first and newest-first reads.
    expect(oldestRead![0].orderBy).toEqual([{ scheduledAt: "asc" }, { id: "asc" }]);
    expect(newestRead![0].orderBy).toEqual([{ scheduledAt: "desc" }, { id: "desc" }]);
    expect(oldestRead![0].take + newestRead![0].take).toBe(20); // ALERT_SAMPLE_IDS
  });

  it("BOUNDARY at floor: each row-type has exactly ONE owning bucket (no double-count, no gap) — recoverable/in-window buckets are `gte: floor` inclusive, ancient buckets are `lt: floor` exclusive, and abandoned alone has no lower bound", async () => {
    installCount({
      ancientPublishable: 1,
      ancientAwaiting: 1,
      awaiting: 1,
      abandoned: 1,
      abandonedAncient: 1,
    });
    installFindMany({ ancientSample: sampleIds(1), abandonedSample: sampleIds(1) });
    await recoverOverdueScheduledPosts(NOW);

    const floor = new Date(NOW - MAX_OVERDUE_MS);
    const cutoff = new Date(NOW - OVERDUE_GRACE_MS);
    const wheres = mocks.prisma.scheduledPost.count.mock.calls.map((c) => c[0].where);

    // Recoverable (publishable) window [floor, cutoff], BOTH bounds inclusive → a
    // publishable row exactly AT floor is recoverable.
    const recoverable = mocks.prisma.scheduledPost.findMany.mock.calls[0][0].where;
    expect(recoverable.scheduledAt).toEqual({ lte: cutoff, gte: floor });

    // Ancient publishable + ancient awaiting: strictly `lt: floor` (exclusive) → a
    // row AT floor is NOT ancient, so a publishable floor row is owned ONLY by the
    // recoverable bucket and a marker floor row ONLY by in-window awaiting.
    const ancientPub = wheres.find(
      (w) => w.scheduledAt?.lt !== undefined && w.videoId !== undefined,
    );
    const ancientAwait = wheres.find(
      (w) => w.scheduledAt?.lt !== undefined && w.videoId === undefined,
    );
    expect(ancientPub?.scheduledAt).toEqual({ lt: floor });
    expect(ancientAwait?.scheduledAt).toEqual({ lt: floor });

    // In-window awaiting: [floor, cutoff] inclusive → owns a MARKER row at floor.
    const inWindowAwait = wheres.find(
      (w) => w.AND !== undefined && w.scheduledAt?.gte !== undefined,
    );
    expect(inWindowAwait?.scheduledAt).toEqual({ lte: cutoff, gte: floor });

    // Abandoned: `lte: cutoff`, NO lower bound → owns a MARKERLESS row at floor AND
    // every markerless row below it. The only bucket without a floor — precisely
    // why an abandoned shell keeps its alert as it ages past the floor.
    const abandoned = wheres.find((w) => w.campaignId === null);
    expect(abandoned?.scheduledAt).toEqual({ lte: cutoff });
    expect(abandoned?.scheduledAt?.gte).toBeUndefined();
  });

  // ── Both-ends abandoned sample: the alert must not hide fresh rows ─────────
  //
  // The abandoned count spans all ages (`lte: cutoff`, no floor). A single
  // oldest-first `take: 20` lets ~20 ancient shells occupy the sample forever, so
  // a shell abandoned TODAY never appears in `sampleIds` even as the count climbs.
  // We widened the alert for aged rows and, in doing so, made fresh rows invisible.
  // Fix: sample the oldest half AND the newest half, deduped.

  it("REGRESSION (fresh shell hidden): with 21 ancient markerless shells PLUS one abandoned TODAY, the fresh id MUST appear in the alert sampleIds — an oldest-first take:20 buries it", async () => {
    // 21 ancient shells (staggered, all > 7d old) + 1 fresh (3 min overdue).
    const ancient = Array.from({ length: 21 }, (_, i) => ({
      id: `anc-${i}`,
      scheduledAt: new Date(NOW - MAX_OVERDUE_MS - (i + 1) * 60 * 60 * 1000),
    }));
    const fresh = { id: "fresh-today", scheduledAt: new Date(NOW - 3 * 60 * 1000) };
    installCount({ abandoned: 1, abandonedAncient: 21 }); // count spans all ages → 22
    installFindMany({ recoverable: [], abandonedRows: [...ancient, fresh] });

    const res = await recoverOverdueScheduledPosts(NOW);
    expect(res.skippedAbandoned).toBe(22);

    const abandonedAlerts = mocks.recordAlert.mock.calls.filter(
      (c) => c[0].code === ALERT_CODES.SCHEDULED_SHELLS_ABANDONED,
    );
    expect(abandonedAlerts).toHaveLength(1);
    const sampleIds: string[] = abandonedAlerts[0][0].context.sampleIds;
    // The decisive assertion: the freshly-abandoned row is visible in the sample.
    expect(sampleIds).toContain("fresh-today");
    // The oldest shells are represented too (the aged incident isn't dropped).
    expect(sampleIds).toContain("anc-20"); // the single oldest
    // Still bounded.
    expect(sampleIds.length).toBeLessThanOrEqual(20);
  });

  it("the abandoned sample is deduped by id and never exceeds ALERT_SAMPLE_IDS — with fewer than 20 rows the oldest-half and newest-half overlap and collapse to the distinct set", async () => {
    const rows = Array.from({ length: 6 }, (_, i) => ({
      id: `r${i}`,
      scheduledAt: new Date(NOW - (i + 1) * 24 * 60 * 60 * 1000),
    }));
    installCount({ abandoned: 6 });
    installFindMany({ abandonedRows: rows });

    const res = await recoverOverdueScheduledPosts(NOW);
    expect(res.skippedAbandoned).toBe(6);

    const alert = mocks.recordAlert.mock.calls.find(
      (c) => c[0].code === ALERT_CODES.SCHEDULED_SHELLS_ABANDONED,
    )![0];
    const sampleIds: string[] = alert.context.sampleIds;
    expect(new Set(sampleIds).size).toBe(sampleIds.length); // no duplicate ids
    expect(sampleIds).toHaveLength(6); // the full distinct set, not 12
    expect(sampleIds.length).toBeLessThanOrEqual(20);
  });

  it("the alert context carries the sampled age spread (oldest/newest scheduledAt) and `(+N more)` stays honest against the TRUE count when the sample is capped", async () => {
    // 40 rows over 40 days → the sample caps at 20 (10 oldest + 10 newest, no
    // overlap), so `(+N more)` must report count(40) - sample(20) = 20.
    const rows = Array.from({ length: 40 }, (_, i) => ({
      id: `d${i}`,
      scheduledAt: new Date(NOW - (i + 1) * 24 * 60 * 60 * 1000),
    }));
    installCount({ abandoned: 40 });
    installFindMany({ abandonedRows: rows });
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      const res = await recoverOverdueScheduledPosts(NOW);
      expect(res.skippedAbandoned).toBe(40);

      const alert = mocks.recordAlert.mock.calls.find(
        (c) => c[0].code === ALERT_CODES.SCHEDULED_SHELLS_ABANDONED,
      )![0];
      const sampleIds: string[] = alert.context.sampleIds;
      expect(sampleIds).toHaveLength(20); // 10 oldest + 10 newest, disjoint at 40 rows

      // Age spread comes from the SAMPLED rows: oldest = d39 (40d), newest = d0 (1d).
      expect(alert.context.oldestScheduledAt).toBe(rows[39].scheduledAt.toISOString());
      expect(alert.context.newestScheduledAt).toBe(rows[0].scheduledAt.toISOString());

      // `(+N more)` honest against the capped sample: 40 total − 20 sampled = 20.
      const warned = warnSpy.mock.calls.map((c) => String(c[0])).join("\n");
      expect(warned).toContain("(+20 more)");
    } finally {
      warnSpy.mockRestore();
    }
  });

  // ── Ancient bucket: split PUBLISHABLE (alerted) vs AWAITING-PRODUCTION (INFO) ─
  //
  // The stranded alert must page only on rows the worker COULD publish (finished
  // video + >=1 target). Ancient videoless/targetless shells (Ultra script slots
  // / planner grid rows) are unstarted work — INFO-logged, never alerted — so a
  // handful of real losses aren't buried under dozens of shells.

  it("an ancient PUBLISHABLE row (video + >=1 target) is counted as skippedAncientPublishable, appears in the alert id sample, and is NEVER re-enqueued", async () => {
    // Ancient rows are excluded from the recoverable window (they fall below the
    // floor), so it surfaces only via the publishable count + its bounded sample.
    installFindMany({ recoverable: [], ancientSample: [{ id: "anc-pub-1" }] });
    installCount({ ancientPublishable: 1, ancientAwaiting: 0, awaiting: 0, abandoned: 0 });

    const res = await recoverOverdueScheduledPosts(NOW);

    // Never re-enqueued — ancient rows are for a human decision, never published.
    expect(res.reEnqueued).toBe(0);
    expect(mocks.postQueue.add).not.toHaveBeenCalled();

    expect(res.skippedAncientPublishable).toBe(1);
    expect(res.skippedAncientAwaitingProduction).toBe(0);

    const strandedAlerts = mocks.recordAlert.mock.calls.filter(
      (c) => c[0].code === ALERT_CODES.SCHEDULED_POSTS_STRANDED,
    );
    expect(strandedAlerts).toHaveLength(1);
    const alert = strandedAlerts[0][0];
    // ⛳ NOT WARN — ERROR (2026-08-16). The comment four lines above says this
    // alert "must page on" a genuine content loss, and WARN pages NOBODY:
    // `runHealthAlertDigest` (lib/health/digest.ts) queries CRITICAL and ERROR
    // only. Every row counted here is a finished video the creator scheduled
    // that will now never publish — and on the boosted rail one that was already
    // CHARGED. Its two WARN neighbours (SHELLS_ABANDONED, POSTS_TARGETLESS) stay
    // WARN on purpose: they are backlog hygiene, not money moving backwards.
    expect(alert.severity).toBe("ERROR");
    expect(alert.source).toBe(ALERT_SOURCES.CRON_SCHEDULED_RECOVERY);
    expect(alert.context.count).toBe(1);
    expect(alert.context.sampleIds).toEqual(["anc-pub-1"]);
  });

  it("an ancient PUBLISHABLE row (video + >=1 target) alerts as STRANDED and appears in NEITHER the awaiting-production NOR the abandoned bucket", async () => {
    installFindMany({ recoverable: [], ancientSample: [{ id: "anc-pub" }] });
    installCount({
      ancientPublishable: 1,
      ancientAwaiting: 0,
      awaiting: 0,
      abandoned: 0,
      abandonedAncient: 0,
    });
    const res = await recoverOverdueScheduledPosts(NOW);

    expect(res.skippedAncientPublishable).toBe(1);
    expect(res.skippedAncientAwaitingProduction).toBe(0);
    expect(res.skippedAbandoned).toBe(0);

    const stranded = mocks.recordAlert.mock.calls.filter(
      (c) => c[0].code === ALERT_CODES.SCHEDULED_POSTS_STRANDED,
    );
    expect(stranded).toHaveLength(1);
    // A finished, ready ancient video is a STRANDED loss — never "abandoned".
    const abandoned = mocks.recordAlert.mock.calls.filter(
      (c) => c[0].code === ALERT_CODES.SCHEDULED_SHELLS_ABANDONED,
    );
    expect(abandoned).toHaveLength(0);
  });

  it("a MARKER-bearing ancient shell (ultraScriptDroppedAt set) is counted as awaiting-production and NEVER alerted (STRANDED or ABANDONED)", async () => {
    installFindMany({ recoverable: [], ancientSample: [] });
    installCount({
      ancientPublishable: 0,
      ancientAwaiting: 1,
      awaiting: 0,
      abandoned: 0,
      abandonedAncient: 0,
    });
    const res = await recoverOverdueScheduledPosts(NOW);

    expect(res.skippedAncientAwaitingProduction).toBe(1);
    expect(res.skippedAbandoned).toBe(0);
    expect(res.skippedAncientPublishable).toBe(0);
    expect(mocks.recordAlert).not.toHaveBeenCalled();
  });

  it("the ancient PUBLISHABLE count + id sample both filter on video AND >=1 target (same predicate as the recovery sweep); the awaiting-production count filters on the videoless/targetless complement", async () => {
    installCount({ ancientPublishable: 2, ancientAwaiting: 5 });
    installFindMany({ ancientSample: sampleIds(2) });
    await recoverOverdueScheduledPosts(NOW);

    const floor = new Date(NOW - MAX_OVERDUE_MS);

    // ANCIENT PUBLISHABLE count: bare `lt` floor + videoId/targets filter.
    const pubCountCall = mocks.prisma.scheduledPost.count.mock.calls.find(
      (c) =>
        c[0].where.scheduledAt?.lt !== undefined &&
        c[0].where.scheduledAt?.gte === undefined &&
        c[0].where.videoId !== undefined,
    );
    expect(pubCountCall).toBeDefined();
    expect(pubCountCall![0].where.scheduledAt.lt).toEqual(floor);
    expect(pubCountCall![0].where.videoId).toEqual({ not: null });
    expect(pubCountCall![0].where.targets).toEqual({ some: {} });

    // ANCIENT AWAITING-PRODUCTION count: bare `lt` floor + an AND of videoless
    // AND (a live production marker), and NO top-level videoId filter.
    // The marker guard is what keeps a markerless abandoned shell OUT of this
    // bucket (it belongs to the widened abandoned bucket instead).
    const awaitingCountCall = mocks.prisma.scheduledPost.count.mock.calls.find(
      (c) =>
        c[0].where.scheduledAt?.lt !== undefined &&
        c[0].where.scheduledAt?.gte === undefined &&
        c[0].where.videoId === undefined,
    );
    expect(awaitingCountCall).toBeDefined();
    expect(awaitingCountCall![0].where.scheduledAt.lt).toEqual(floor);
    expect(awaitingCountCall![0].where.AND).toEqual([
      { videoId: null },
      {
        OR: [
          { campaignId: { not: null } },
          { ultraScriptDroppedAt: { not: null } },
          { script: { not: null } },
          { referenceVideoId: { not: null } },
          { creativePhase: { not: "NOT_STARTED" } },
          { editorState: { not: "NOT_STARTED" } },
          { editedVideoId: { not: null } },
          { editedByUserId: { not: null } },
          { editStartedAt: { not: null } },
          { editAssets: { some: {} } },
          { editDeliveries: { some: {} } },
          { revisionEvents: { some: {} } },
          { editBreaks: { some: {} } },
          { plannedEditRequests: { some: {} } },
          { batchEditRequestId: { not: null } },
          { editTask: { isNot: null } },
          { editClaimDueAt: { not: null } },
          { editDeliveryDueAt: { not: null } },
        ],
      },
    ]);
    expect(awaitingCountCall![0].where.OR).toBeUndefined();

    // The alert's id SAMPLE is now TWO findMany reads (oldest-first + newest-first),
    // BOTH publishability-filtered, with `take`s that sum to ALERT_SAMPLE_IDS and
    // `select: { id, scheduledAt }` (scheduledAt feeds the age-spread context).
    // ⚠️ THREE `scheduledAt.lt` reads now, not two (2026-09-06). The stranded
    // branch also reads the rows themselves so it can TELL THE CREATOR whose
    // finished video will never publish — previously it raised
    // SCHEDULED_POSTS_STRANDED for an operator and wrote nothing to the person
    // whose post it is. That read is identified by its own `select`
    // ({ id, userId }); the two ALERT SAMPLE reads are the ones selecting
    // `scheduledAt`, and only those are asserted below.
    const sampleCalls = mocks.prisma.scheduledPost.findMany.mock.calls.filter(
      (c) =>
        c[0].where.scheduledAt?.lt !== undefined &&
        c[0].where.scheduledAt?.gte === undefined &&
        c[0].select?.scheduledAt === true,
    );
    expect(sampleCalls).toHaveLength(2);
    for (const [c] of sampleCalls) {
      expect(c.where.videoId).toEqual({ not: null });
      expect(c.where.targets).toEqual({ some: {} });
      expect(c.select).toEqual({ id: true, scheduledAt: true });
    }
    const oldestRead = sampleCalls.find((c) => c[0].orderBy?.[0]?.scheduledAt === "asc");
    const newestRead = sampleCalls.find((c) => c[0].orderBy?.[0]?.scheduledAt === "desc");
    expect(oldestRead).toBeDefined();
    expect(newestRead).toBeDefined();
    // Same deterministic-tiebreaker regression as the abandoned-shell sample:
    // `id` must be a secondary sort key on both reads.
    expect(oldestRead![0].orderBy).toEqual([{ scheduledAt: "asc" }, { id: "asc" }]);
    expect(newestRead![0].orderBy).toEqual([{ scheduledAt: "desc" }, { id: "desc" }]);
    expect(oldestRead![0].take + newestRead![0].take).toBe(20); // ALERT_SAMPLE_IDS cap
  });

  it("an ancient Ultra script shell (videoId null, no targets, ultraScriptDroppedAt set) is counted as awaiting-production, is ABSENT from the alert id sample, and does NOT contribute to the STRANDED count", async () => {
    // No publishable ancient rows → no STRANDED alert and no sample read. The
    // shell shows up only in the awaiting-production ancient count.
    installFindMany({ recoverable: [], ancientSample: [] });
    installCount({ ancientPublishable: 0, ancientAwaiting: 1, awaiting: 0, abandoned: 0 });

    const res = await recoverOverdueScheduledPosts(NOW);

    expect(res.skippedAncientAwaitingProduction).toBe(1);
    expect(res.skippedAncientPublishable).toBe(0);

    // Unstarted script slots must NEVER page an operator.
    const strandedAlerts = mocks.recordAlert.mock.calls.filter(
      (c) => c[0].code === ALERT_CODES.SCHEDULED_POSTS_STRANDED,
    );
    expect(strandedAlerts).toHaveLength(0);
    // And with zero publishable ancient rows the incident is resolved.
    const resolvedStranded = mocks.resolveAlert.mock.calls.filter(
      (c) => c[0].code === ALERT_CODES.SCHEDULED_POSTS_STRANDED,
    );
    expect(resolvedStranded).toHaveLength(1);
  });

  // ── Both-ends STRANDED sample: the newest-stranded row must stay visible ────
  //
  // The stranded set is ancient-only (`scheduledAt < floor`) and monotonically
  // growing — a row enters when it crosses the 7-day floor and never leaves on its
  // own. A post that becomes stranded TODAY is the NEWEST member, so an oldest-first
  // `take: 20` buries it forever while the count climbs. This is the higher-stakes
  // sibling of the abandoned-sample bug: a stranded row is a FINISHED video with
  // real targets that needs a human decision, not a videoless draft.

  it("REGRESSION (newest stranded hidden): with 21 ancient publishable rows, the MOST-recently-stranded id MUST appear in the STRANDED alert sampleIds — an oldest-first take:20 buries it", async () => {
    // str-0 is closest to the floor (1h below) = the newest-stranded; str-20 is the
    // oldest (21h below the floor).
    const rows = Array.from({ length: 21 }, (_, i) => ({
      id: `str-${i}`,
      scheduledAt: new Date(NOW - MAX_OVERDUE_MS - (i + 1) * 60 * 60 * 1000),
    }));
    installCount({ ancientPublishable: 21 });
    installFindMany({ recoverable: [], ancientRows: rows });

    const res = await recoverOverdueScheduledPosts(NOW);
    expect(res.skippedAncientPublishable).toBe(21);

    const strandedAlerts = mocks.recordAlert.mock.calls.filter(
      (c) => c[0].code === ALERT_CODES.SCHEDULED_POSTS_STRANDED,
    );
    expect(strandedAlerts).toHaveLength(1);
    const sampleIds: string[] = strandedAlerts[0][0].context.sampleIds;
    // The decisive assertion: the most-recently-stranded post is visible.
    expect(sampleIds).toContain("str-0");
    // The oldest is represented too (the aged incident isn't dropped).
    expect(sampleIds).toContain("str-20");
    expect(sampleIds.length).toBeLessThanOrEqual(20);
  });

  it("the STRANDED sample is deduped by id and capped at ALERT_SAMPLE_IDS — fewer than 20 rows collapse to the distinct set", async () => {
    const rows = Array.from({ length: 7 }, (_, i) => ({
      id: `p${i}`,
      scheduledAt: new Date(NOW - MAX_OVERDUE_MS - (i + 1) * 60 * 60 * 1000),
    }));
    installCount({ ancientPublishable: 7 });
    installFindMany({ recoverable: [], ancientRows: rows });

    const res = await recoverOverdueScheduledPosts(NOW);
    expect(res.skippedAncientPublishable).toBe(7);

    const alert = mocks.recordAlert.mock.calls.find(
      (c) => c[0].code === ALERT_CODES.SCHEDULED_POSTS_STRANDED,
    )![0];
    const sampleIds: string[] = alert.context.sampleIds;
    expect(new Set(sampleIds).size).toBe(sampleIds.length); // no duplicate ids
    expect(sampleIds).toHaveLength(7); // the full distinct set, not 14
    expect(sampleIds.length).toBeLessThanOrEqual(20);
  });

  it("the STRANDED alert context carries the sampled age spread (oldest/newest scheduledAt)", async () => {
    const rows = Array.from({ length: 30 }, (_, i) => ({
      id: `q${i}`,
      scheduledAt: new Date(NOW - MAX_OVERDUE_MS - (i + 1) * 24 * 60 * 60 * 1000),
    }));
    installCount({ ancientPublishable: 30 });
    installFindMany({ recoverable: [], ancientRows: rows });

    await recoverOverdueScheduledPosts(NOW);

    const alert = mocks.recordAlert.mock.calls.find(
      (c) => c[0].code === ALERT_CODES.SCHEDULED_POSTS_STRANDED,
    )![0];
    const sampleIds: string[] = alert.context.sampleIds;
    expect(sampleIds).toHaveLength(20); // 10 oldest + 10 newest, disjoint at 30 rows
    // q0 = newest (1d below floor), q29 = oldest (30d below floor).
    expect(alert.context.newestScheduledAt).toBe(rows[0].scheduledAt.toISOString());
    expect(alert.context.oldestScheduledAt).toBe(rows[29].scheduledAt.toISOString());
  });

  it("MIXED 60 publishable + 60 shells: the STRANDED alert count is the TRUE publishable total (60) — not 120 (missing filter) and not the 20-id sample cap", async () => {
    // The decisive regression: it catches BOTH the missing publishability filter
    // (which counts all 120 ancient rows) AND a sample-vs-count swap (which
    // reports the 20-id sample length).
    installCount({ ancientPublishable: 60, ancientAwaiting: 60, awaiting: 0, abandoned: 0 });
    // 60 distinct-age publishable rows so the two ends (10 oldest + 10 newest) are
    // disjoint and the bounded sample is exactly 20.
    const strandedRows = Array.from({ length: 60 }, (_, i) => ({
      id: `pub-${i}`,
      scheduledAt: new Date(NOW - MAX_OVERDUE_MS - (i + 1) * 60 * 60 * 1000),
    }));
    installFindMany({ recoverable: [], ancientRows: strandedRows });

    const res = await recoverOverdueScheduledPosts(NOW);

    expect(res.skippedAncientPublishable).toBe(60);
    expect(res.skippedAncientAwaitingProduction).toBe(60);

    const strandedAlerts = mocks.recordAlert.mock.calls.filter(
      (c) => c[0].code === ALERT_CODES.SCHEDULED_POSTS_STRANDED,
    );
    expect(strandedAlerts).toHaveLength(1);
    const alert = strandedAlerts[0][0];
    expect(alert.context.count).toBe(60); // TRUE publishable count — NOT 120, NOT 20
    expect(alert.context.sampleIds).toHaveLength(20); // bounded sample, <= ALERT_SAMPLE_IDS
    expect(new Set(alert.context.sampleIds).size).toBe(20); // deduped, distinct
    // Exactly one alert — the 60 awaiting-production shells raise none.
    expect(mocks.recordAlert).toHaveBeenCalledTimes(1);
  });

  it("zero publishable ancient rows but many ancient shells → NO STRANDED alert, resolveAlert closes the incident, and the publishable id-sample read is skipped", async () => {
    installCount({ ancientPublishable: 0, ancientAwaiting: 45, awaiting: 0, abandoned: 0 });
    installFindMany({ recoverable: [], ancientSample: [] });

    const res = await recoverOverdueScheduledPosts(NOW);

    expect(res.skippedAncientAwaitingProduction).toBe(45);
    expect(res.skippedAncientPublishable).toBe(0);

    const strandedAlerts = mocks.recordAlert.mock.calls.filter(
      (c) => c[0].code === ALERT_CODES.SCHEDULED_POSTS_STRANDED,
    );
    expect(strandedAlerts).toHaveLength(0);
    const resolvedStranded = mocks.resolveAlert.mock.calls.filter(
      (c) => c[0].code === ALERT_CODES.SCHEDULED_POSTS_STRANDED,
    );
    expect(resolvedStranded).toHaveLength(1);
    // The bounded id-sample read only happens inside the publishable > 0 branch,
    // so with zero publishable rows no bare-`lt` findMany is issued.
    const sampleRead = mocks.prisma.scheduledPost.findMany.mock.calls.find(
      (c) => c[0].where.scheduledAt?.lt !== undefined && c[0].where.scheduledAt?.gte === undefined,
    );
    expect(sampleRead).toBeUndefined();
  });

  it("the ancient reads filter on a bare `lt` floor (no gte) so ancient rows can never occupy the recovery cap", async () => {
    installCount({ ancientPublishable: 3, ancientAwaiting: 2 });
    installFindMany({ ancientSample: sampleIds(3) });
    await recoverOverdueScheduledPosts(NOW);
    const ancientCountCall = mocks.prisma.scheduledPost.count.mock.calls.find(
      (c) => c[0].where.scheduledAt?.lt !== undefined && c[0].where.scheduledAt?.gte === undefined,
    );
    expect(ancientCountCall?.[0].where.scheduledAt.lt).toEqual(new Date(NOW - MAX_OVERDUE_MS));
  });

  // ── No spam on a healthy tick ─────────────────────────────────────────────

  it("emits NO alert when there is nothing to report (healthy tick)", async () => {
    // All counts default to 0, no recoverable rows.
    const res = await recoverOverdueScheduledPosts(NOW);
    expect(res).toEqual({
      scanned: 0,
      reEnqueued: 0,
      skippedAncientPublishable: 0,
      skippedAncientAwaitingProduction: 0,
      skippedAwaitingProduction: 0,
      skippedAbandoned: 0,
      skippedTargetlessWithVideo: 0,
      recoveredIds: [],
    });
    expect(mocks.recordAlert).not.toHaveBeenCalled();
    expect(mocks.prisma.scheduledPost.updateMany).not.toHaveBeenCalled();
    expect(mocks.postQueue.add).not.toHaveBeenCalled();
    // Nothing to report → any stale incident is auto-resolved (self-healing).
    expect(mocks.resolveAlert).toHaveBeenCalled();
  });

  it("zero rows → resolveAlert fires for BOTH the STRANDED and the ABANDONED codes (both incidents self-heal, not just one)", async () => {
    await recoverOverdueScheduledPosts(NOW);
    const resolvedCodes = mocks.resolveAlert.mock.calls.map((c) => c[0].code);
    expect(resolvedCodes).toContain(ALERT_CODES.SCHEDULED_POSTS_STRANDED);
    expect(resolvedCodes).toContain(ALERT_CODES.SCHEDULED_SHELLS_ABANDONED);
    expect(mocks.recordAlert).not.toHaveBeenCalled();
  });

  // ── Off-by-one: floor is the boundary between recoverable and ancient ──────

  it("boundary: floor is INCLUSIVE for the recoverable window (gte floor) and EXCLUSIVE for ancient (lt floor); cutoff is INCLUSIVE (lte)", async () => {
    installCount({ ancientPublishable: 1 });
    installFindMany({ ancientSample: sampleIds(1) });
    await recoverOverdueScheduledPosts(NOW);

    const floor = new Date(NOW - MAX_OVERDUE_MS);
    const cutoff = new Date(NOW - OVERDUE_GRACE_MS);

    // Recoverable window: [floor, cutoff] — a row exactly at floor OR exactly at
    // cutoff is recoverable (both bounds inclusive).
    const recoverable = mocks.prisma.scheduledPost.findMany.mock.calls[0][0].where;
    expect(recoverable.scheduledAt.gte).toEqual(floor);
    expect(recoverable.scheduledAt.lte).toEqual(cutoff);

    // Ancient: strictly < floor. So a row exactly AT floor is recoverable, not
    // ancient — no double-count, no gap at the boundary.
    const ancientCountCall = mocks.prisma.scheduledPost.count.mock.calls.find(
      (c) => c[0].where.scheduledAt?.lt !== undefined && c[0].where.scheduledAt?.gte === undefined,
    );
    expect(ancientCountCall?.[0].where.scheduledAt.lt).toEqual(floor);
  });

  it("empty backlog → all-zero result, no writes, no alerts", async () => {
    const res = await recoverOverdueScheduledPosts(NOW);
    expect(res).toEqual({
      scanned: 0,
      reEnqueued: 0,
      skippedAncientPublishable: 0,
      skippedAncientAwaitingProduction: 0,
      skippedAwaitingProduction: 0,
      skippedAbandoned: 0,
      skippedTargetlessWithVideo: 0,
      recoveredIds: [],
    });
    expect(mocks.prisma.scheduledPost.updateMany).not.toHaveBeenCalled();
    expect(mocks.postQueue.add).not.toHaveBeenCalled();
    expect(mocks.recordAlert).not.toHaveBeenCalled();
  });
});

// ─── SCHEDULED_SHELLS_ABANDONED — unchanged-set re-alert suppression ───────
//
// health-sweep finding 7: the sweep runs every ~60s and re-alerts the SAME
// unchanged abandoned set every tick (production measured 1,752+ occurrences
// for 17 unchanged rows). lib/alerts/unchanged-set-suppression.ts fixes this
// by fingerprinting the set and skipping recordAlert when it hasn't changed
// (short of the 24h heartbeat). These tests drive that integration end-to-end
// through recoverOverdueScheduledPosts, with prisma.systemAlert.findUnique
// standing in for "what the previous tick wrote".

describe("SCHEDULED_SHELLS_ABANDONED — unchanged-set re-alert suppression", () => {
  const HEARTBEAT_MS = 24 * 60 * 60 * 1000;

  it("the SAME abandoned set on the very next tick fires exactly ONE alert total (the second tick is suppressed)", async () => {
    installCount({ abandoned: 2, awaiting: 0 });
    installFindMany({ abandonedSample: sampleIds(2) });

    // Tick 1 — no prior row — fires and records a setFingerprint.
    mocks.prisma.systemAlert.findUnique.mockResolvedValueOnce(null);
    await recoverOverdueScheduledPosts(NOW);
    const tick1Alert = mocks.recordAlert.mock.calls.find(
      (c) => c[0].code === ALERT_CODES.SCHEDULED_SHELLS_ABANDONED,
    );
    expect(tick1Alert).toBeDefined();
    const setFingerprint = tick1Alert![0].context.setFingerprint as string;
    expect(typeof setFingerprint).toBe("string");
    expect(setFingerprint.length).toBeGreaterThan(0);

    // Tick 2, 60s later — SAME set (identical count + sample) — the "prior
    // row" mirrors what tick 1 just wrote and is fresh (well inside 24h).
    mocks.prisma.systemAlert.findUnique.mockResolvedValueOnce({
      context: { setFingerprint },
      lastSeenAt: new Date(NOW),
      resolvedAt: null,
    });
    await recoverOverdueScheduledPosts(NOW + 60_000);

    const abandonedAlerts = mocks.recordAlert.mock.calls.filter(
      (c) => c[0].code === ALERT_CODES.SCHEDULED_SHELLS_ABANDONED,
    );
    expect(abandonedAlerts).toHaveLength(1); // still just tick 1's alert
  });

  it("the abandoned set CHANGES (a new shell appears) → the second tick fires again, NOT suppressed", async () => {
    installCount({ abandoned: 2, awaiting: 0 });
    installFindMany({ abandonedSample: sampleIds(2) });
    mocks.prisma.systemAlert.findUnique.mockResolvedValueOnce(null);
    await recoverOverdueScheduledPosts(NOW);
    const tick1Alert = mocks.recordAlert.mock.calls.find(
      (c) => c[0].code === ALERT_CODES.SCHEDULED_SHELLS_ABANDONED,
    );
    const oldFingerprint = tick1Alert![0].context.setFingerprint as string;

    // Tick 2 — the set GREW to 3 (a new shell abandoned) — count differs, so
    // the freshly-computed fingerprint differs from the stale one on the
    // "prior row", even though that row is fresh and still open.
    installCount({ abandoned: 3, awaiting: 0 });
    installFindMany({ abandonedSample: sampleIds(3) });
    mocks.prisma.systemAlert.findUnique.mockResolvedValueOnce({
      context: { setFingerprint: oldFingerprint },
      lastSeenAt: new Date(NOW),
      resolvedAt: null,
    });
    await recoverOverdueScheduledPosts(NOW + 60_000);

    const abandonedAlerts = mocks.recordAlert.mock.calls.filter(
      (c) => c[0].code === ALERT_CODES.SCHEDULED_SHELLS_ABANDONED,
    );
    expect(abandonedAlerts).toHaveLength(2); // fired again — genuinely new info
  });

  it("the abandoned set SHRINKS (a shell clears) → the second tick fires again, NOT suppressed", async () => {
    installCount({ abandoned: 3, awaiting: 0 });
    installFindMany({ abandonedSample: sampleIds(3) });
    mocks.prisma.systemAlert.findUnique.mockResolvedValueOnce(null);
    await recoverOverdueScheduledPosts(NOW);
    const tick1Alert = mocks.recordAlert.mock.calls.find(
      (c) => c[0].code === ALERT_CODES.SCHEDULED_SHELLS_ABANDONED,
    );
    const oldFingerprint = tick1Alert![0].context.setFingerprint as string;

    installCount({ abandoned: 2, awaiting: 0 });
    installFindMany({ abandonedSample: sampleIds(2) });
    mocks.prisma.systemAlert.findUnique.mockResolvedValueOnce({
      context: { setFingerprint: oldFingerprint },
      lastSeenAt: new Date(NOW),
      resolvedAt: null,
    });
    await recoverOverdueScheduledPosts(NOW + 60_000);

    const abandonedAlerts = mocks.recordAlert.mock.calls.filter(
      (c) => c[0].code === ALERT_CODES.SCHEDULED_SHELLS_ABANDONED,
    );
    expect(abandonedAlerts).toHaveLength(2);
  });

  it("an UNCHANGED set still re-alerts once the 24h heartbeat window elapses — the incident never goes silent forever", async () => {
    installCount({ abandoned: 2, awaiting: 0 });
    installFindMany({ abandonedSample: sampleIds(2) });
    mocks.prisma.systemAlert.findUnique.mockResolvedValueOnce(null);
    await recoverOverdueScheduledPosts(NOW);
    const tick1Alert = mocks.recordAlert.mock.calls.find(
      (c) => c[0].code === ALERT_CODES.SCHEDULED_SHELLS_ABANDONED,
    );
    const setFingerprint = tick1Alert![0].context.setFingerprint as string;

    // Same set, but the "prior row" was last seen exactly at tick 1's time —
    // this tick lands just PAST the 24h heartbeat boundary.
    mocks.prisma.systemAlert.findUnique.mockResolvedValueOnce({
      context: { setFingerprint },
      lastSeenAt: new Date(NOW),
      resolvedAt: null,
    });
    await recoverOverdueScheduledPosts(NOW + HEARTBEAT_MS + 1);

    const abandonedAlerts = mocks.recordAlert.mock.calls.filter(
      (c) => c[0].code === ALERT_CODES.SCHEDULED_SHELLS_ABANDONED,
    );
    expect(abandonedAlerts).toHaveLength(2); // tick 1 + the 24h heartbeat re-alert
  });

  it("an UNCHANGED set well inside the 24h window is suppressed even across several ticks", async () => {
    installCount({ abandoned: 2, awaiting: 0 });
    installFindMany({ abandonedSample: sampleIds(2) });
    mocks.prisma.systemAlert.findUnique.mockResolvedValueOnce(null);
    await recoverOverdueScheduledPosts(NOW);
    const tick1Alert = mocks.recordAlert.mock.calls.find(
      (c) => c[0].code === ALERT_CODES.SCHEDULED_SHELLS_ABANDONED,
    );
    const setFingerprint = tick1Alert![0].context.setFingerprint as string;

    for (let i = 1; i <= 5; i++) {
      mocks.prisma.systemAlert.findUnique.mockResolvedValueOnce({
        context: { setFingerprint },
        lastSeenAt: new Date(NOW), // never advances — mirrors "no write happened"
        resolvedAt: null,
      });
      await recoverOverdueScheduledPosts(NOW + i * 60_000);
    }

    const abandonedAlerts = mocks.recordAlert.mock.calls.filter(
      (c) => c[0].code === ALERT_CODES.SCHEDULED_SHELLS_ABANDONED,
    );
    expect(abandonedAlerts).toHaveLength(1); // only tick 1 — 5 suppressed ticks
  });

  it("a RESOLVED prior incident is NOT suppressed — an operator-closed row must reopen on the next occurrence", async () => {
    installCount({ abandoned: 2, awaiting: 0 });
    installFindMany({ abandonedSample: sampleIds(2) });
    const setFingerprint = hashIdSet(["s0", "s1", "count:2"]);
    mocks.prisma.systemAlert.findUnique.mockResolvedValueOnce({
      context: { setFingerprint },
      lastSeenAt: new Date(NOW - 60_000),
      resolvedAt: new Date(NOW - 30_000), // an operator resolved it
    });
    await recoverOverdueScheduledPosts(NOW);

    const abandonedAlerts = mocks.recordAlert.mock.calls.filter(
      (c) => c[0].code === ALERT_CODES.SCHEDULED_SHELLS_ABANDONED,
    );
    expect(abandonedAlerts).toHaveLength(1); // reopens, not suppressed
  });
});

// ─── sampleBothEnds — the shared both-ends sampler (unit) ───────────────────
//
// Models real Postgres ordering + limit over a declared row set, so these tests
// exercise the dedupe/cap/age-spread logic directly, independent of the sweep.

describe("sampleBothEnds", () => {
  // A row set, newest-first ids d0..d{n-1} (d0 is the most recent).
  function ageRows(n: number): { id: string; scheduledAt: Date }[] {
    return Array.from({ length: n }, (_, i) => ({
      id: `d${i}`,
      scheduledAt: new Date(NOW - (i + 1) * 24 * 60 * 60 * 1000),
    }));
  }
  function installRows(rows: { id: string; scheduledAt: Date }[]) {
    mocks.prisma.scheduledPost.findMany.mockImplementation(async (args: {
      orderBy?: { scheduledAt?: "asc" | "desc"; id?: "asc" | "desc" }[];
      take?: number;
    }) => {
      const dir = args.orderBy?.[0]?.scheduledAt === "desc" ? "desc" : "asc";
      const sorted = [...rows].sort((a, b) => {
        const scheduledDelta =
          dir === "desc"
            ? b.scheduledAt.getTime() - a.scheduledAt.getTime()
            : a.scheduledAt.getTime() - b.scheduledAt.getTime();
        if (scheduledDelta !== 0) return scheduledDelta;
        // Tiebreaker mirrors the production `id` secondary sort.
        return dir === "desc" ? b.id.localeCompare(a.id) : a.id.localeCompare(b.id);
      });
      return typeof args.take === "number" ? sorted.slice(0, args.take) : sorted;
    });
  }
  const WHERE = {} as Parameters<typeof sampleBothEnds>[0];

  it("empty set → no ids and null age spread", async () => {
    installRows([]);
    const r = await sampleBothEnds(WHERE, 20);
    expect(r.sampleIds).toEqual([]);
    expect(r.oldestScheduledAt).toBeNull();
    expect(r.newestScheduledAt).toBeNull();
  });

  it("fewer rows than limit → the FULL distinct set (halves overlap, deduped), age spread = min/max of all", async () => {
    const rows = ageRows(6);
    installRows(rows);
    const r = await sampleBothEnds(WHERE, 20);
    expect(new Set(r.sampleIds).size).toBe(r.sampleIds.length); // no dups
    expect(r.sampleIds.length).toBe(6);
    expect(new Set(r.sampleIds)).toEqual(new Set(rows.map((x) => x.id)));
    expect(r.newestScheduledAt).toBe(rows[0].scheduledAt.toISOString()); // d0 newest
    expect(r.oldestScheduledAt).toBe(rows[5].scheduledAt.toISOString()); // d5 oldest
  });

  it("exactly `limit` rows → all `limit` ids, disjoint halves, no duplicates", async () => {
    const rows = ageRows(20);
    installRows(rows);
    const r = await sampleBothEnds(WHERE, 20);
    expect(r.sampleIds).toHaveLength(20);
    expect(new Set(r.sampleIds).size).toBe(20);
    expect(new Set(r.sampleIds)).toEqual(new Set(rows.map((x) => x.id)));
  });

  it("more rows than limit → capped at `limit`; only the oldest half + newest half surface, the MIDDLE is omitted", async () => {
    const rows = ageRows(50);
    installRows(rows);
    const r = await sampleBothEnds(WHERE, 20);
    expect(r.sampleIds).toHaveLength(20);
    expect(new Set(r.sampleIds).size).toBe(20);
    // Newest 10: d0..d9. Oldest 10: d49..d40. A middle row (d25) is NOT sampled.
    expect(r.sampleIds).toContain("d0"); // newest
    expect(r.sampleIds).toContain("d49"); // oldest
    expect(r.sampleIds).not.toContain("d25"); // middle omitted
    expect(r.newestScheduledAt).toBe(rows[0].scheduledAt.toISOString());
    expect(r.oldestScheduledAt).toBe(rows[49].scheduledAt.toISOString());
  });

  it("overlap between halves at an ODD count → no duplicate ids, newest end gets the extra slot", async () => {
    // limit 5 → oldestTake=2, newestTake=3. 4 rows → halves overlap.
    const rows = ageRows(4);
    installRows(rows);
    const r = await sampleBothEnds(WHERE, 5);
    expect(new Set(r.sampleIds).size).toBe(r.sampleIds.length);
    expect(r.sampleIds.length).toBe(4); // all distinct rows, capped ok
    expect(new Set(r.sampleIds)).toEqual(new Set(["d0", "d1", "d2", "d3"]));
  });

  it("issues exactly two reads — oldest-first + newest-first — whose takes sum to `limit`", async () => {
    installRows(ageRows(3));
    await sampleBothEnds(WHERE, 20);
    const calls = mocks.prisma.scheduledPost.findMany.mock.calls;
    expect(calls).toHaveLength(2);
    const asc = calls.find((c) => c[0].orderBy?.[0]?.scheduledAt === "asc");
    const desc = calls.find((c) => c[0].orderBy?.[0]?.scheduledAt === "desc");
    expect(asc).toBeDefined();
    expect(desc).toBeDefined();
    expect(asc![0].take + desc![0].take).toBe(20);
    expect(asc![0].select).toEqual({ id: true, scheduledAt: true });
  });

  it("deterministic tiebreaker (PR #783 finding): both reads carry `id` as a secondary sort key, so tied scheduledAt values can't churn the sampled id set tick-to-tick", async () => {
    installRows(ageRows(3));
    await sampleBothEnds(WHERE, 20);
    const calls = mocks.prisma.scheduledPost.findMany.mock.calls;
    const asc = calls.find((c) => c[0].orderBy?.[0]?.scheduledAt === "asc");
    const desc = calls.find((c) => c[0].orderBy?.[0]?.scheduledAt === "desc");
    expect(asc![0].orderBy).toEqual([{ scheduledAt: "asc" }, { id: "asc" }]);
    expect(desc![0].orderBy).toEqual([{ scheduledAt: "desc" }, { id: "desc" }]);
  });
});

// ─── Worker "fired too early" timing boundary (mirrors worker/index.ts) ─────
//
// The worker guard re-enqueues instead of publishing when a still-SCHEDULED
// post's scheduledAt is more than EARLY_REENQUEUE_BUFFER_MS in the future.
// Mirrored here (the worker module can't be imported — import side effects).

function firedTooEarly(scheduledAt: Date, now: number): boolean {
  return scheduledAt.getTime() > now + EARLY_REENQUEUE_BUFFER_MS;
}

describe("worker too-early timing boundary", () => {
  it("treats a job that fired well before scheduledAt as mistimed", () => {
    expect(firedTooEarly(new Date(NOW + 60 * 60 * 1000), NOW)).toBe(true); // 1h early
  });

  it("does NOT trip on a job firing at (or just after) scheduledAt — normal jitter", () => {
    expect(firedTooEarly(new Date(NOW), NOW)).toBe(false);
    expect(firedTooEarly(new Date(NOW - 5_000), NOW)).toBe(false); // 5s late
    expect(firedTooEarly(new Date(NOW + EARLY_REENQUEUE_BUFFER_MS), NOW)).toBe(false); // exactly at buffer
  });

  it("trips just past the buffer", () => {
    expect(firedTooEarly(new Date(NOW + EARLY_REENQUEUE_BUFFER_MS + 1), NOW)).toBe(true);
  });
});

// ─── hasActiveProductionMarker — in-memory twin of ACTIVE_PRODUCTION_MARKERS ─
//
// Exported (2026-07-29 hardening, codex-711) so lib/drive/recover-targetless-shells.ts
// can apply the SAME "is this row protected from destructive cleanup?" rule
// this module's own Prisma `where` predicate encodes, instead of re-deriving
// its own copy that could silently drift. Pure function — no mocking needed.
describe("hasActiveProductionMarker", () => {
  const clean = {
    campaignId: null as string | null,
    ultraScriptDroppedAt: null as Date | null,
    script: null as string | null,
    referenceVideoId: null as string | null,
    creativePhase: "NOT_STARTED",
  };

  it("returns false when every marker is absent (genuinely abandoned)", () => {
    expect(hasActiveProductionMarker(clean)).toBe(false);
  });

  it("returns true when campaignId is set", () => {
    expect(hasActiveProductionMarker({ ...clean, campaignId: "camp-1" })).toBe(true);
  });

  it("returns true when ultraScriptDroppedAt is set", () => {
    expect(
      hasActiveProductionMarker({ ...clean, ultraScriptDroppedAt: new Date(NOW) }),
    ).toBe(true);
  });

  it("returns true when script is set", () => {
    expect(hasActiveProductionMarker({ ...clean, script: "some script" })).toBe(true);
  });

  it("returns true when referenceVideoId is set", () => {
    expect(hasActiveProductionMarker({ ...clean, referenceVideoId: "ref-1" })).toBe(
      true,
    );
  });

  it("returns true when creativePhase has moved off NOT_STARTED", () => {
    expect(hasActiveProductionMarker({ ...clean, creativePhase: "FILMING" })).toBe(
      true,
    );
  });

  it("keeps editor evidence separate from the planner's production marker", () => {
    const editor = { editorState: "NOT_STARTED", editedVideoId: null, editedByUserId: null, editStartedAt: null, editClaimDueAt: null, editDeliveryDueAt: null, batchEditRequestId: null, editTask: null,
      _count: { editAssets: 0, editDeliveries: 0, revisionEvents: 0, editBreaks: 0, plannedEditRequests: 0 } };
    expect(hasActiveProductionMarker(clean)).toBe(false);
    expect(hasEditingWorkMarker(editor)).toBe(false);
    expect(hasEditingWorkMarker({ ...editor, editorState: "IN_PROGRESS" })).toBe(true);
    expect(hasEditingWorkMarker({ ...editor, batchEditRequestId: "request-1" })).toBe(true);
    expect(hasEditingWorkMarker({ ...editor, editClaimDueAt: new Date(NOW) })).toBe(true);
    expect(hasEditingWorkMarker({ ...editor, editDeliveryDueAt: new Date(NOW) })).toBe(true);
    expect(hasEditingWorkMarker({ ...editor, editTask: { id: "task-1" } })).toBe(true);
    expect(hasEditingWorkMarker({ ...editor, _count: { ...editor._count, editAssets: 1 } })).toBe(true);
    expect(hasEditingWorkMarker({ ...editor, _count: { ...editor._count, plannedEditRequests: 1 } })).toBe(true);
  });
});

/**
 * TARGETLESS-WITH-VIDEO — the 2026-07-30 production incident.
 *
 * FOUR live rows (one the owner's own, campaign "Personal Brand") sat
 * `status=SCHEDULED`, `scheduledAt` ~15h in the past, `publishJobId=null`, with a
 * FINISHED video attached and a public review link shared — and ZERO
 * `PostTarget` rows. They were invisible to BOTH sweepers:
 *   - `recoverOverdueScheduledPosts` requires `targets: { some: {} }` to
 *     re-enqueue (correctly — the worker throws on a targetless post), and then
 *     mis-filed them into the videoless buckets, whose messages assert the row has
 *     "no video/targets". That is FALSE for these rows: the video exists; the
 *     missing thing is a DESTINATION ACCOUNT. Three of the four carried an
 *     active-production marker, so they landed in `skippedAwaitingProduction`,
 *     which is INFO-only and NEVER alerted → total silence. The fourth landed in
 *     `skippedAbandoned`, whose live WARN row (occurrenceCount 2,444) claimed it
 *     had "no video/targets" while holding a real video.
 *   - `recoverDriveTargetlessShells` — the sweeper written for exactly this shape
 *     — is gated on `video: { driveFileId: { not: null } }`
 *     (lib/drive/recover-targetless-shells.ts:176). All four videos were direct
 *     uploads (`driveFileId` null), so it never saw them.
 *
 * So the class had NO operator signal at all. These tests pin the missing bucket:
 * counted, WARN-alerted under its OWN code, and — decisively — EXCLUDED from the
 * videoless predicates so no alert can claim a video-bearing row has no video.
 *
 * The sweep still must NOT re-enqueue them: we cannot invent a destination
 * account, and `reEnqueueScheduledPublish` clamps a past `scheduledAt` to
 * `delayMs = 0`, so a re-enqueue would just fail the job in a tight loop.
 */
describe("targetless-with-video bucket (2026-07-30 incident)", () => {
  it("counts SCHEDULED rows that have a video but ZERO targets and returns them as skippedTargetlessWithVideo", async () => {
    installFindMany({});
    installCount({ targetlessWithVideo: 4 });

    const res = await recoverOverdueScheduledPosts(NOW);

    expect(res.skippedTargetlessWithVideo).toBe(4);
    // Never re-enqueued — no destination account exists to publish to.
    expect(res.reEnqueued).toBe(0);
    expect(mocks.postQueue.add).not.toHaveBeenCalled();
  });

  it("queries the bucket with videoId NOT null + zero targets over an age-UNBOUNDED window", async () => {
    installFindMany({});
    installCount({ targetlessWithVideo: 1 });

    await recoverOverdueScheduledPosts(NOW);

    const call = mocks.prisma.scheduledPost.count.mock.calls.find(
      // Tight discriminator: the ANCIENT-PUBLISHABLE count also carries a
      // top-level `videoId`, but with `targets: { some: {} }`.
      (c) =>
        c[0].where.videoId !== undefined &&
        c[0].where.targets?.none !== undefined,
    );
    expect(call).toBeDefined();
    const where = call![0].where;
    expect(where.status).toBe("SCHEDULED");
    expect(where.videoId).toEqual({ not: null });
    expect(where.targets).toEqual({ none: {} });
    // `lte: cutoff` with NO `gte: floor` — same rationale as ABANDONED: the row
    // is just as broken at 30 days as at 15 hours, so the alert must not
    // self-resolve the moment the row ages past MAX_OVERDUE_MS.
    expect(where.scheduledAt).toEqual({ lte: new Date(NOW - OVERDUE_GRACE_MS) });
  });

  it("fires a WARN SCHEDULED_POSTS_TARGETLESS alert carrying the TRUE count and a bounded id sample", async () => {
    installFindMany({
      targetlessRows: [
        { id: "tl-old", scheduledAt: new Date(NOW - 30 * 24 * 60 * 60 * 1000) },
        { id: "tl-new", scheduledAt: new Date(NOW - 15 * 60 * 60 * 1000) },
      ],
    });
    installCount({ targetlessWithVideo: 2 });

    await recoverOverdueScheduledPosts(NOW);

    const alert = mocks.recordAlert.mock.calls.find(
      (c) => c[0].code === ALERT_CODES.SCHEDULED_POSTS_TARGETLESS,
    );
    expect(alert).toBeDefined();
    expect(alert![0].severity).toBe("WARN");
    expect(alert![0].source).toBe(ALERT_SOURCES.CRON_SCHEDULED_RECOVERY);
    expect(alert![0].context.count).toBe(2);
    // Both-ends sample: the set is age-skewed and grows, so a row that becomes
    // targetless TODAY (the NEWEST member) must not be buried behind old ones.
    expect(alert![0].context.sampleIds).toEqual(
      expect.arrayContaining(["tl-old", "tl-new"]),
    );
    // The message must NOT claim the row has no video — that was the bug.
    expect(alert![0].message).not.toMatch(/no video/i);
  });

  it("resolves the alert when the bucket is empty", async () => {
    installFindMany({});
    installCount({ targetlessWithVideo: 0 });

    await recoverOverdueScheduledPosts(NOW);

    expect(mocks.resolveAlert).toHaveBeenCalledWith(
      expect.objectContaining({ code: ALERT_CODES.SCHEDULED_POSTS_TARGETLESS }),
    );
  });

  it("EXCLUDES video-bearing rows from the videoless buckets, so no alert claims a row with a video has none", async () => {
    installFindMany({});
    installCount({ awaiting: 0, ancientAwaiting: 0, abandoned: 0 });

    await recoverOverdueScheduledPosts(NOW);

    // In-window AWAITING PRODUCTION ("awaiting footage") must key on
    // `videoId: null` ALONE. The old `OR: [{videoId:null},{targets:{none:{}}}]`
    // also swallowed rows whose footage had ALREADY landed.
    const awaitingCall = mocks.prisma.scheduledPost.count.mock.calls.find(
      (c) => c[0].where.AND !== undefined && c[0].where.scheduledAt?.gte !== undefined,
    );
    expect(awaitingCall).toBeDefined();
    expect(awaitingCall![0].where.AND[0]).toEqual({ videoId: null });

    // ANCIENT awaiting-production: same narrowing.
    const ancientAwaitingCall = mocks.prisma.scheduledPost.count.mock.calls.find(
      (c) =>
        c[0].where.AND !== undefined &&
        c[0].where.scheduledAt?.lt !== undefined &&
        c[0].where.scheduledAt?.gte === undefined,
    );
    expect(ancientAwaitingCall).toBeDefined();
    expect(ancientAwaitingCall![0].where.AND[0]).toEqual({ videoId: null });

    // ABANDONED: an empty shell has NO video. A row holding a real video is not
    // an abandoned partial-create — it is a finished video missing a target.
    const abandonedCall = mocks.prisma.scheduledPost.count.mock.calls.find(
      (c) => c[0].where.campaignId === null,
    );
    expect(abandonedCall).toBeDefined();
    expect(abandonedCall![0].where.videoId).toBeNull();
    expect(abandonedCall![0].where.OR).toBeUndefined();
  });
});

// ─── The AUTO-EDIT publish gates (owner 2026-08-04) ─────────────────────────
//
// This sweep is the SINGLE MOST DANGEROUS place for the auto-edit hold to leak,
// and unlike the staff-Sheet handoff the risk is not theoretical. Trace the
// composer's Plan path: it commits a planner row with targets, a schedule and
// NO video, so `canEnqueue` in PATCH /api/posts/[id] mints no publish job; when
// the editor delivers, `addDeliveredEditToPlanner` fills `videoId` with a bare
// `updateMany` and enqueues nothing either. THIS SWEEP IS THEREFORE THE ONLY
// THING THAT EVER PUSHES SUCH A ROW TOWARD PUBLISHING — it sees (SCHEDULED,
// past due, has video, has targets) and re-enqueues within ~2 minutes.
//
// Which means: without `NOT_EDIT_GATED_WHERE` in the queries below, the overdue
// sweep is the mechanism by which an unapproved machine cut reaches Instagram.
describe("auto-edit gated posts are never dragged onto the publish queue", () => {
  it("the RE-ENQUEUE query carries the exclusion fragment verbatim", async () => {
    installFindMany({});
    await recoverOverdueScheduledPosts(NOW);

    const recoverableCall = mocks.prisma.scheduledPost.findMany.mock.calls.find(
      (c) => c[0].where.scheduledAt?.gte !== undefined && c[0].where.scheduledAt?.lte !== undefined,
    );
    expect(recoverableCall).toBeDefined();
    // ⚠️ MOVED 2026-09-05: the fragment lives inside `AND` now, because a
    // SECOND relation fragment joined it (`NO_OPEN_PAID_EDIT_REQUEST_WHERE`,
    // the Ripple-pool hold). BOTH key `plannedEditRequests`, so spreading them
    // side by side would have SILENTLY OVERWRITTEN this one and dropped the
    // auto-edit exclusion entirely — the collision this assertion now guards.
    //
    // Compared against the EXPORTED fragments, not retyped literals: the point
    // of the shared constants is that the exclusion here and the predicates the
    // worker evaluates describe one set.
    expect(recoverableCall![0].where.plannedEditRequests).toBeUndefined();
    // ⚠️ MOVED AGAIN 2026-09-06: a THIRD fragment joined them,
    // `NOT_OUT_AT_EDITOR_WHERE` (editor-hold reason 1, `creativePhase =
    // EDITING` — the ordinary state of the ASSIGNED-editor rail). Neither of
    // the first two matched it, so this sweep re-enqueued a post sitting with
    // an editor every 60 s, the worker refused it every time, and the
    // creator's Activity list grew two WARN rows a minute for the whole
    // turnaround. It is NOT keyed on `plannedEditRequests`, so it could have
    // been spread — it is in `AND` with its siblings so the three read as one
    // list of "holds the worker will refuse".
    // ⚠️ AND A FOURTH, 2026-09-06 — the TRIAL BOUNDARY (`notTrialLapsedWhere`,
    // lib/posts/trial-hold.ts). Owner: *"the posts that are leftover when the
    // trial ends shuoldnt go up and should be paused"*. The publish worker
    // pauses those rows, so this sweep must stop dragging them back onto the
    // queue — the same re-enqueue loop the third fragment was added for.
    //
    // It is the only one of the four that is CLOCK-DEPENDENT, which is why it
    // is a function of `now` rather than a frozen constant: it is compared
    // against the sweep's OWN clock here so the SQL boundary and the worker's
    // in-process predicate cannot judge different instants. Behaviourally
    // evaluated (rows in, verdict out) in
    // lib/scheduling/__tests__/handoff-sweep-exclusion.test.ts.
    expect(recoverableCall![0].where.AND).toEqual([
      NOT_EDIT_GATED_WHERE,
      NO_OPEN_PAID_EDIT_REQUEST_WHERE,
      NOT_OUT_AT_EDITOR_WHERE,
      notTrialLapsedWhere(new Date(NOW)),
    ]);
  });

  it("an edit-gated overdue row is NOT re-enqueued (the fragment is what excludes it)", async () => {
    // The mock models the exclusion the way Postgres would: a row carrying a
    // live auto-edit request simply does not come back from a query that says
    // `plannedEditRequests: { none: ... }`. Deleting the fragment from the
    // production query makes this fixture reachable again and the assertion
    // below flips — which is exactly the regression under test.
    mocks.prisma.scheduledPost.findMany.mockImplementation(async (args: {
      where: {
        scheduledAt?: { gte?: Date; lte?: Date };
        plannedEditRequests?: unknown;
        AND?: unknown;
      };
    }) => {
      const w = args.where ?? {};
      const isRecoverable =
        w.scheduledAt?.gte !== undefined && w.scheduledAt?.lte !== undefined;
      if (!isRecoverable) return [];
      // The ONE overdue row in this "database" is edit-gated. MOVED
      // 2026-09-05: the exclusion moved into `AND`, so that is where the mock
      // now looks for it — deleting the fragment from the production query
      // still makes this fixture reachable and flips the assertion below.
      const excluded = ((w.AND ?? []) as Array<Record<string, unknown>>).some(
        (c) => c.plannedEditRequests !== undefined,
      );
      return excluded ? [] : [overdueRow("gated", 30)];
    });

    const res = await recoverOverdueScheduledPosts(NOW);

    expect(res.reEnqueued).toBe(0);
    expect(res.recoveredIds).toEqual([]);
    expect(mocks.postQueue.add).not.toHaveBeenCalled();
    expect(mocks.prisma.scheduledPost.updateMany).not.toHaveBeenCalled();
  });

  it("the ANCIENT-STRANDED alert query excludes gated rows — 'publish late' is what the hold forbids", async () => {
    // The STRANDED alert tells an operator the row "needs a human decision
    // (publish late or cancel)". For an edit-gated post "publish late" is the
    // precise thing the gate exists to prevent, and the decision belongs to the
    // creator (who has already been notified), not to an operator.
    installFindMany({});
    await recoverOverdueScheduledPosts(NOW);

    const ancientPublishableCall = mocks.prisma.scheduledPost.count.mock.calls.find(
      (c) =>
        c[0].where.scheduledAt?.lt !== undefined &&
        c[0].where.scheduledAt?.gte === undefined &&
        c[0].where.videoId !== undefined,
    );
    expect(ancientPublishableCall).toBeDefined();
    expect(ancientPublishableCall![0].where.plannedEditRequests).toEqual(
      (NOT_EDIT_GATED_WHERE as Record<string, unknown>).plannedEditRequests,
    );
  });

  it("the staleness window the gates use is the SAME grace this sweep uses", async () => {
    // `lib/posts/edit-gates.ts` restates the constant rather than importing it
    // (this module pulls in BullMQ and the gate module must stay client-safe).
    // The duplication is guarded here, from the side that already mocks BullMQ.
    const { EDIT_GATE_STALE_GRACE_MS } = await import("@/lib/posts/edit-gates");
    expect(EDIT_GATE_STALE_GRACE_MS).toBe(OVERDUE_GRACE_MS);
  });
});

// ═══════════════════════════════════════════════════════════════════════════
// THE RIPPLE-POOL HOLD IS EXCLUDED TOO (editing-assignment-14, review)
// ═══════════════════════════════════════════════════════════════════════════

/**
 * A pool row held by reason 3 of `lib/posts/editor-hold.ts` is NOT excluded by
 * `NOT_EDIT_GATED_WHERE` — that fragment only ever matches `autoEdit: true`,
 * and the pool arm creates `autoEdit: false`. So this sweep re-enqueued the row
 * every ~2 minutes for as long as the hold lasted (up to 72h per claim cycle),
 * the worker refused it every time, and each refusal wrote a WARN PostLog:
 * roughly 2000 identical lines in that post's creator-visible Activity list.
 *
 * ⚠️ THIS IS NOT THE WIDENING THAT WAS REJECTED. Widening
 * `LIVE_AUTO_EDIT_REQUEST` was refused because DELIVERED is FOREVER, so it
 * would take every pool post off this sweep permanently. `OPEN` is not
 * forever: both exits (a delivery, or a timeout's cancel + refund) leave
 * AVAILABLE/CLAIMED, so the row returns on the next tick.
 */
describe("a post whose PAID pool edit is out is not re-enqueued either", () => {
  it("the two relation fragments compose with AND, never by spreading", () => {
    // Both key `plannedEditRequests` and `batchEditRequest`. A spread would silently overwrite — the
    // single most likely way for this exclusion to be lost in a later edit.
    expect(Object.keys(NOT_EDIT_GATED_WHERE)).toEqual(["plannedEditRequests", "batchEditRequest"]);
    expect(Object.keys(NO_OPEN_PAID_EDIT_REQUEST_WHERE)).toEqual([
      "plannedEditRequests",
      "batchEditRequest",
    ]);
    expect({
      ...NOT_EDIT_GATED_WHERE,
      ...NO_OPEN_PAID_EDIT_REQUEST_WHERE,
    }).toEqual(NO_OPEN_PAID_EDIT_REQUEST_WHERE);
  });

  it("an open-paid overdue row is NOT re-enqueued", async () => {
    mocks.prisma.scheduledPost.findMany.mockImplementation(async (args: {
      where: { scheduledAt?: { gte?: Date; lte?: Date }; AND?: unknown };
    }) => {
      const w = args.where ?? {};
      const isRecoverable =
        w.scheduledAt?.gte !== undefined && w.scheduledAt?.lte !== undefined;
      if (!isRecoverable) return [];
      // The "database" holds ONE overdue row and its pool job is CLAIMED, so
      // the open-paid fragment is what must keep it out.
      const excluded = ((w.AND ?? []) as Array<Record<string, unknown>>).some(
        (c) =>
          JSON.stringify(c) === JSON.stringify(NO_OPEN_PAID_EDIT_REQUEST_WHERE),
      );
      return excluded ? [] : [overdueRow("pool-held", 30)];
    });

    const res = await recoverOverdueScheduledPosts(NOW);

    expect(res.reEnqueued).toBe(0);
    expect(mocks.postQueue.add).not.toHaveBeenCalled();
  });

  it("the ANCIENT-STRANDED alert still SEES a pool row — an operator should", async () => {
    // Deliberately asymmetric with the re-enqueue query. A pool hold that has
    // outlived the 7-day floor has blown its 72h bound and is exactly what the
    // operator alert is for; silencing it there would hide the one signal that
    // a hold went unbounded.
    installFindMany({});
    await recoverOverdueScheduledPosts(NOW);

    const ancientPublishableCall =
      mocks.prisma.scheduledPost.count.mock.calls.find(
        (c) =>
          c[0].where.scheduledAt?.lt !== undefined &&
          c[0].where.scheduledAt?.gte === undefined &&
          c[0].where.videoId !== undefined,
      );
    expect(ancientPublishableCall).toBeDefined();
    expect(ancientPublishableCall![0].where.AND).toBeUndefined();
    expect(ancientPublishableCall![0].where.plannedEditRequests).toEqual(
      (NOT_EDIT_GATED_WHERE as Record<string, unknown>).plannedEditRequests,
    );
  });
});
