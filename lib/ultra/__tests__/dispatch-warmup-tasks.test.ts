/**
 * lib/ultra/__tests__/dispatch-warmup-tasks.test.ts
 *
 * Area under test: the VaWarmupTask minting that happens when a brand-approved
 * ULTRA post is dispatched (Increment 3). Two layers:
 *
 *  A) mintWarmupTasks (lib/ultra/dispatch-effects.ts) in ISOLATION — the exact
 *     PRE/POST window math, the assigned-VA ownership, PENDING status, the
 *     compound-unique upsert key, and idempotency (a re-dispatch must NOT reset
 *     an already-progressed task's status).
 *
 *  B) dispatchUltraPost (lib/ultra/dispatch.ts) END-TO-END with the REAL pure
 *     scheduler (@/lib/va/schedule) + the REAL schedule-context loader + the
 *     REAL mintWarmupTasks — proving the minted rows are anchored to the slot
 *     the scheduler actually picked, owned by the ASSIGNED VA (not the creator),
 *     and correct even when the slot rolls to the next working day.
 *
 * Every assertion pins an EXACT value (window instants to the millisecond, the
 * vaUserId string, PENDING, the upsert key) — never "did not throw".
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const MS_PER_MIN = 60_000;

// ── Mocks: only the I/O boundary + best-effort side channels. The scheduler,
// plan resolver, warmup-gate, schedule-context loader, and mintWarmupTasks stay
// REAL so the tests exercise the true math. ─────────────────────────────────
const mocks = vi.hoisted(() => ({
  prisma: {
    scheduledPost: {
      findUnique: vi.fn(),
      findMany: vi.fn(),
      findFirst: vi.fn(),
      updateMany: vi.fn(),
    },
    vaAssignment: { findUnique: vi.fn(), findMany: vi.fn() },
    vaProfile: { findUnique: vi.fn() },
    campaign: { findMany: vi.fn() },
    postTarget: { updateMany: vi.fn() },
    vaWarmupTask: { upsert: vi.fn(), deleteMany: vi.fn(), updateMany: vi.fn() },
    $transaction: vi.fn(),
  },
  postQueue: { add: vi.fn() },
  enqueuePostReminder: vi.fn(),
  cancelPostReminderJob: vi.fn(),
  publishPostEvent: vi.fn(),
  createNotification: vi.fn(),
  cancelVaWarmupReminderJobs: vi.fn(),
  scheduleVaWarmupRemindersForUltraPost: vi.fn(),
  adminRecipients: vi.fn(),
  enqueueEmail: vi.fn(),
}));

vi.mock("@/lib/prisma", () => ({ prisma: mocks.prisma }));
vi.mock("@/lib/queue", () => ({
  postQueue: mocks.postQueue,
  enqueuePostReminder: mocks.enqueuePostReminder,
  cancelPostReminderJob: mocks.cancelPostReminderJob,
}));
vi.mock("@/lib/redis-pubsub", () => ({ publishPostEvent: mocks.publishPostEvent }));
vi.mock("@/lib/notification-service", () => ({
  createNotification: mocks.createNotification,
}));
vi.mock("@/lib/va/warmup-reminder", () => ({
  cancelVaWarmupReminderJobs: mocks.cancelVaWarmupReminderJobs,
  scheduleVaWarmupRemindersForUltraPost: mocks.scheduleVaWarmupRemindersForUltraPost,
}));
vi.mock("@/lib/admin-recipients", () => ({ adminRecipients: mocks.adminRecipients }));
vi.mock("@/lib/email/outbox", () => ({ enqueueEmail: mocks.enqueueEmail }));
vi.mock("@/lib/email/brand", () => ({ emailShell: (b: string) => `<shell>${b}</shell>` }));
vi.mock("@/lib/email/video-card", () => ({ escapeHtml: (s: string) => s }));

import { mintWarmupTasks } from "@/lib/ultra/dispatch-effects";
import { dispatchUltraPost } from "@/lib/ultra/dispatch";

import { ENTITLED_MANAGED_CREATOR, ENTITLED_PLAN_FIELDS } from "@/lib/va/__tests__/fixtures/managed-fulfilment";
beforeEach(() => {
  vi.clearAllMocks();
  mocks.prisma.vaWarmupTask.upsert.mockResolvedValue({});
  mocks.prisma.vaWarmupTask.deleteMany.mockResolvedValue({ count: 2 });
  // W2: the MISSED-scoped re-dispatch reset (no-op here — no MISSED rows seeded).
  mocks.prisma.vaWarmupTask.updateMany.mockResolvedValue({ count: 0 });
  // Interactive transaction: run the callback with the real mock as `tx` so
  // claim → promote → mint route through the spies (and a claim-loss sentinel
  // throw propagates out, exactly as a real aborted tx would).
  mocks.prisma.$transaction.mockImplementation(
    async (fn: (tx: unknown) => Promise<unknown>) => fn(mocks.prisma),
  );
  mocks.prisma.scheduledPost.updateMany.mockResolvedValue({ count: 1 });
  mocks.prisma.postTarget.updateMany.mockResolvedValue({ count: 1 });
  mocks.postQueue.add.mockResolvedValue({});
  mocks.enqueuePostReminder.mockResolvedValue(undefined);
  mocks.cancelPostReminderJob.mockResolvedValue(undefined);
  mocks.createNotification.mockResolvedValue(undefined);
  mocks.cancelVaWarmupReminderJobs.mockResolvedValue(undefined);
  mocks.scheduleVaWarmupRemindersForUltraPost.mockResolvedValue(undefined);
  mocks.adminRecipients.mockResolvedValue([]);
  mocks.enqueueEmail.mockResolvedValue(undefined);
});

/** Pull the PRE/POST upsert calls in a kind-keyed map (order-independent). */
function warmupUpsertsByKind() {
  const calls = mocks.prisma.vaWarmupTask.upsert.mock.calls.map((c) => c[0]);
  const byKind: Record<string, (typeof calls)[number]> = {};
  for (const arg of calls) {
    const kind = arg.where.scheduledPostId_kind.kind;
    byKind[kind] = arg;
  }
  return byKind;
}

// ─────────────────────────────────────────────────────────────────────────────
// A) mintWarmupTasks in isolation — exact window math + idempotency.
// ─────────────────────────────────────────────────────────────────────────────
describe("mintWarmupTasks — PRE/POST window exactness", () => {
  const SLOT = new Date("2026-07-08T16:20:00.000Z");

  it("mints exactly two rows: PRE=[slot−preMin, slot], POST=[slot, slot+postMin], PENDING, owned by the ASSIGNED VA", async () => {
    await mintWarmupTasks("post-1", "va-assigned", SLOT, {
      warmupPreMin: 10,
      warmupPostMin: 5,
    });

    expect(mocks.prisma.vaWarmupTask.upsert).toHaveBeenCalledTimes(2);
    const byKind = warmupUpsertsByKind();

    // ── PRE ──────────────────────────────────────────────────────────────
    const pre = byKind.PRE;
    expect(pre, "a PRE task must be minted").toBeTruthy();
    // Compound-unique upsert key (idempotency gate).
    expect(pre.where).toEqual({
      scheduledPostId_kind: { scheduledPostId: "post-1", kind: "PRE" },
    });
    // PRE starts warmupPreMin BEFORE the slot and ends AT the slot.
    expect(pre.create.windowStart).toEqual(
      new Date(SLOT.getTime() - 10 * MS_PER_MIN),
    );
    expect(pre.create.windowEnd).toEqual(SLOT);
    // Owned by the VA that was passed in — NOT the creator.
    expect(pre.create.vaUserId).toBe("va-assigned");
    expect(pre.create.kind).toBe("PRE");
    expect(pre.create.status).toBe("PENDING");
    expect(pre.create.scheduledPostId).toBe("post-1");

    // ── POST ─────────────────────────────────────────────────────────────
    const post = byKind.POST;
    expect(post, "a POST task must be minted").toBeTruthy();
    expect(post.where).toEqual({
      scheduledPostId_kind: { scheduledPostId: "post-1", kind: "POST" },
    });
    // POST starts AT the slot and ends warmupPostMin AFTER it.
    expect(post.create.windowStart).toEqual(SLOT);
    expect(post.create.windowEnd).toEqual(
      new Date(SLOT.getTime() + 5 * MS_PER_MIN),
    );
    expect(post.create.vaUserId).toBe("va-assigned");
    expect(post.create.kind).toBe("POST");
    expect(post.create.status).toBe("PENDING");
  });

  it("honors non-default warmup pre/post minutes (VaProfile override 20/8)", async () => {
    await mintWarmupTasks("post-2", "va-2", SLOT, {
      warmupPreMin: 20,
      warmupPostMin: 8,
    });
    const byKind = warmupUpsertsByKind();
    expect(byKind.PRE.create.windowStart).toEqual(
      new Date(SLOT.getTime() - 20 * MS_PER_MIN),
    );
    expect(byKind.PRE.create.windowEnd).toEqual(SLOT);
    expect(byKind.POST.create.windowStart).toEqual(SLOT);
    expect(byKind.POST.create.windowEnd).toEqual(
      new Date(SLOT.getTime() + 8 * MS_PER_MIN),
    );
  });

  it("IDEMPOTENT re-time: the update branch re-times the windows but must NOT reset status (an already-DONE warmup stays DONE)", async () => {
    await mintWarmupTasks("post-3", "va-3", SLOT, {
      warmupPreMin: 10,
      warmupPostMin: 5,
    });
    const byKind = warmupUpsertsByKind();

    // The update path re-times the window + re-points the VA…
    expect(byKind.PRE.update.windowStart).toEqual(
      new Date(SLOT.getTime() - 10 * MS_PER_MIN),
    );
    expect(byKind.PRE.update.windowEnd).toEqual(SLOT);
    expect(byKind.PRE.update.vaUserId).toBe("va-3");
    // …but it must NOT write `status`, or a re-dispatch would revert a
    // DONE/IN-PROGRESS warmup back to PENDING and make the VA redo it.
    expect(byKind.PRE.update).not.toHaveProperty("status");
    expect(byKind.POST.update).not.toHaveProperty("status");
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// B) dispatchUltraPost end-to-end — real scheduler feeds real mintWarmupTasks.
// ─────────────────────────────────────────────────────────────────────────────

const CREATOR = "creator-1";
const VA = "va-1"; // deliberately DIFFERENT from the creator
const POST_ID = "sp-brand-approved-1";
const CAMPAIGN_ID = "camp-1";

/** A brand-approved ULTRA post row satisfying every dispatch guard. */
function brandApprovedPostRow() {
  return {
    id: POST_ID,
    userId: CREATOR,
    campaignId: CAMPAIGN_ID,
    videoId: "vid-1",
    status: "PENDING_APPROVAL",
    // Brand-ready footage (editor finished) so the Inc 9 footage guard passes.
    creativePhase: "FEEDBACK",
    editorState: "DONE",
    // ROSTERED creator (spec Q17: dispatch gates on MEMBERSHIP, not the plan).
    user: { managedByVa: { id: "va-assignment-1" }, ...ENTITLED_PLAN_FIELDS },
    // isBrandSponsoredCampaign — brandId set + non-COMMUNITY orgType.
    campaign: { brandId: "brand-1", brand: { orgType: "BRAND" } },
  };
}

/**
 * Wire the schedule-context reads for a single VA managing a single creator,
 * one 3×/day brand campaign, an empty stagger pool, and no prior post.
 * `workingHours: null` → the default 09:00–17:00 shift, warmup PRE 10 / POST 5.
 */
function installScheduleContext() {
  // dispatch's own guard read + loadUltraScheduleContext's read both hit
  // scheduledPost.findUnique; one full row satisfies both (extra selected
  // fields are harmless).
  mocks.prisma.scheduledPost.findUnique.mockResolvedValue(brandApprovedPostRow());
  mocks.prisma.vaAssignment.findUnique.mockResolvedValue({
    vaUserId: VA,
    vpnRegion: null,
  });
  mocks.prisma.vaAssignment.findMany.mockResolvedValue([{ creatorUserId: CREATOR }]);
  mocks.prisma.vaProfile.findUnique.mockResolvedValue({
    timezone: "America/Los_Angeles",
    workingHours: null,
  });
  mocks.prisma.campaign.findMany.mockResolvedValue([
    { id: CAMPAIGN_ID, userId: CREATOR, dailyVideos: 3, postIntervalMin: 120, user: ENTITLED_MANAGED_CREATOR },
  ]);
  mocks.prisma.scheduledPost.findMany.mockResolvedValue([]); // no placed times
  mocks.prisma.scheduledPost.findFirst.mockResolvedValue(null); // no prior post
}

describe("dispatchUltraPost — warmup tasks anchored to the real scheduler slot", () => {
  it("mints PRE/POST windows around the slot dispatch actually assigned, owned by the ASSIGNED VA (not the creator)", async () => {
    installScheduleContext();
    // 08:00 America/Los_Angeles (PDT = UTC−7) → first grid slot 09:00 local
    // qualifies (warmup-doable: 08:50 ≥ 08:05).
    const now = new Date("2026-07-08T15:00:00.000Z");

    const res = await dispatchUltraPost({ postId: POST_ID, now });

    expect(res.ok).toBe(true);
    expect(res.reason).toBe("scheduled");

    // The slot dispatch committed to the DB (single source of truth). The claim
    // WHERE carries the footage-readiness invariants (Inc 9 / S2): a concurrent
    // revision that reset creativePhase/editorState (or cleared an Ultra script
    // row's videoId) inside the claim window makes this predicate MISS the row.
    const claim = mocks.prisma.scheduledPost.updateMany.mock.calls[0][0];
    expect(claim.where).toEqual({
      id: POST_ID,
      status: "PENDING_APPROVAL",
      creativePhase: "FEEDBACK",
      editorState: "DONE",
      videoId: "vid-1",
    });
    // D2 (scoped slot index): the claim STAMPS vaGridManaged — the row enters the
    // managed scheduling protocol here, so the partial slot-unique index (WHERE
    // vaGridManaged IS TRUE) constrains it from this dispatch on.
    expect(claim.data.vaGridManaged).toBe(true);
    const slot: Date = claim.data.scheduledAt;
    expect(res.scheduledAt).toEqual(slot);

    // Sanity: the slot is ~09:00 PDT (16:00 UTC) ± 3-min jitter, i.e. warmable.
    const nineAmUtc = new Date("2026-07-08T16:00:00.000Z").getTime();
    expect(Math.abs(slot.getTime() - nineAmUtc)).toBeLessThanOrEqual(3 * MS_PER_MIN);
    expect(slot.getTime() - 10 * MS_PER_MIN).toBeGreaterThan(
      now.getTime() + 5 * MS_PER_MIN,
    );

    // Exactly two warmup rows, anchored to THAT slot, owned by the VA.
    expect(mocks.prisma.vaWarmupTask.upsert).toHaveBeenCalledTimes(2);
    const byKind = warmupUpsertsByKind();

    expect(byKind.PRE.create.vaUserId).toBe(VA);
    expect(byKind.PRE.create.vaUserId).not.toBe(CREATOR);
    expect(byKind.PRE.create.windowStart).toEqual(
      new Date(slot.getTime() - 10 * MS_PER_MIN),
    );
    expect(byKind.PRE.create.windowEnd).toEqual(slot);
    expect(byKind.PRE.create.status).toBe("PENDING");

    expect(byKind.POST.create.vaUserId).toBe(VA);
    expect(byKind.POST.create.windowStart).toEqual(slot);
    expect(byKind.POST.create.windowEnd).toEqual(
      new Date(slot.getTime() + 5 * MS_PER_MIN),
    );
    expect(byKind.POST.create.status).toBe("PENDING");
  });

  it("EDGE — slot pushed to the NEXT working day still mints correct windows around the rolled-forward slot", async () => {
    installScheduleContext();
    // 16:59 PDT (23:59 UTC): every one of today's 09/11/13 slots is already
    // un-warmable, so the pure scheduler rolls to tomorrow's 09:00 local.
    const now = new Date("2026-07-08T23:59:00.000Z");

    const res = await dispatchUltraPost({ postId: POST_ID, now });
    expect(res.ok).toBe(true);

    const slot: Date = mocks.prisma.scheduledPost.updateMany.mock.calls[0][0].data
      .scheduledAt;

    // Rolled to the NEXT calendar day (UTC 09-Jul, ~09:00 PDT = 16:00 UTC).
    expect(slot.getUTCDate()).toBe(9);
    const nextNineAmUtc = new Date("2026-07-09T16:00:00.000Z").getTime();
    expect(Math.abs(slot.getTime() - nextNineAmUtc)).toBeLessThanOrEqual(
      3 * MS_PER_MIN,
    );
    // Still fully warmable relative to `now`.
    expect(slot.getTime() - 10 * MS_PER_MIN).toBeGreaterThan(
      now.getTime() + 5 * MS_PER_MIN,
    );

    // Windows track the rolled-forward slot exactly (no drift to `now`/today).
    const byKind = warmupUpsertsByKind();
    expect(byKind.PRE.create.windowStart).toEqual(
      new Date(slot.getTime() - 10 * MS_PER_MIN),
    );
    expect(byKind.PRE.create.windowEnd).toEqual(slot);
    expect(byKind.POST.create.windowStart).toEqual(slot);
    expect(byKind.POST.create.windowEnd).toEqual(
      new Date(slot.getTime() + 5 * MS_PER_MIN),
    );
    expect(byKind.PRE.create.vaUserId).toBe(VA);
    expect(byKind.POST.create.vaUserId).toBe(VA);
  });

  it("does NOT mint warmup tasks when the atomic claim is lost (a concurrent dispatch already moved the post)", async () => {
    installScheduleContext();
    // Context loads fine (findUnique keeps returning the full row for both the
    // guard read and the schedule-context read + the post-claim status probe),
    // but the atomic PENDING_APPROVAL→SCHEDULED claim matches 0 rows.
    mocks.prisma.scheduledPost.updateMany.mockResolvedValue({ count: 0 });

    const res = await dispatchUltraPost({
      postId: POST_ID,
      now: new Date("2026-07-08T15:00:00.000Z"),
    });

    expect(res.ok).toBe(false);
    expect(res.reason).toBe("already-dispatched");
    // The decisive property: a lost claim mints NOTHING and enqueues NOTHING.
    expect(mocks.prisma.vaWarmupTask.upsert).not.toHaveBeenCalled();
    expect(mocks.postQueue.add).not.toHaveBeenCalled();
  });
});
