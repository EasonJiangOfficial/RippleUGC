/**
 * lib/ultra/__tests__/dispatch.test.ts — INCREMENT 3 dispatch-core.
 *
 * Adversarial coverage of the ULTRA approval→dispatch choke point
 * (`dispatchUltraPost`). These tests exercise the REAL pure scheduler
 * (`@/lib/va/schedule` is passed through), the REAL side-effect minting
 * (`@/lib/ultra/dispatch-effects` is NOT mocked — its leaf deps are), and a
 * stateful Prisma mock that models the PENDING_APPROVAL → SCHEDULED transition
 * so idempotency is proven end-to-end (not stubbed).
 *
 * Property under test:
 *   1. Approving a brand video assigns scheduledAt = the onBrandApproval slot,
 *      enqueues EXACTLY ONE publish job (delay = slot − now, jobId = the CAS
 *      publishJobId), and UPSERTS EXACTLY TWO VaWarmupTask rows
 *      (PRE [slot−10, slot], POST [slot, slot+5]).
 *   2. Re-dispatching the SAME post creates NO 2nd job and NO duplicate tasks
 *      (status guard + lost-CAS both short-circuit).
 *   3. NoQualifyingSlotError is caught, surfaced as { reason: "no-slot" }, and
 *      an admin alert is fired — never thrown to the caller.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

// ─── Hoisted mock fns ────────────────────────────────────────────────────────
const h = vi.hoisted(() => ({
  // Prisma
  scheduledPostFindUnique: vi.fn(),
  scheduledPostUpdateMany: vi.fn(),
  postTargetUpdateMany: vi.fn(),
  vaWarmupTaskUpsert: vi.fn(),
  vaWarmupTaskDeleteMany: vi.fn(),
  vaWarmupTaskUpdateMany: vi.fn(),
  // Queue
  postQueueAdd: vi.fn(),
  enqueuePostReminder: vi.fn(),
  cancelPostReminderJob: vi.fn(),
  // schedule-context loader
  loadUltraScheduleContext: vi.fn(),
  // dispatch-effects leaf deps
  publishPostEvent: vi.fn(),
  createNotification: vi.fn(),
  cancelVaWarmupReminderJobs: vi.fn(),
  scheduleVaWarmupRemindersForUltraPost: vi.fn(),
  adminRecipients: vi.fn(),
  enqueueEmail: vi.fn(),
  // per-test override for the pure scheduler's fill step (default: real)
  onBrandApprovalImpl: null as null | ((input: unknown) => Date),
}));

vi.mock("@/lib/prisma", () => {
  const prismaObj = {
    scheduledPost: {
      findUnique: (...a: unknown[]) => h.scheduledPostFindUnique(...a),
      updateMany: (...a: unknown[]) => h.scheduledPostUpdateMany(...a),
    },
    postTarget: {
      updateMany: (...a: unknown[]) => h.postTargetUpdateMany(...a),
    },
    vaWarmupTask: {
      upsert: (...a: unknown[]) => h.vaWarmupTaskUpsert(...a),
      deleteMany: (...a: unknown[]) => h.vaWarmupTaskDeleteMany(...a),
      updateMany: (...a: unknown[]) => h.vaWarmupTaskUpdateMany(...a),
    },
    // Interactive transaction: run the callback with the SAME mock as `tx` so
    // claim/promote/mint route through the spies above. The claim's sentinel
    // throw (count 0) rejects the callback → propagates out (real rollback would
    // discard the no-op claim; the stateful updateMany mock already models that).
    $transaction: async (fn: (tx: unknown) => Promise<unknown>) => fn(prismaObj),
  };
  return { prisma: prismaObj };
});

vi.mock("@/lib/queue", () => ({
  postQueue: { add: (...a: unknown[]) => h.postQueueAdd(...a) },
  enqueuePostReminder: (...a: unknown[]) => h.enqueuePostReminder(...a),
  cancelPostReminderJob: (...a: unknown[]) => h.cancelPostReminderJob(...a),
}));

vi.mock("@/lib/redis-pubsub", () => ({
  publishPostEvent: (...a: unknown[]) => h.publishPostEvent(...a),
}));

vi.mock("@/lib/ultra/schedule-context", () => ({
  loadUltraScheduleContext: (...a: unknown[]) => h.loadUltraScheduleContext(...a),
  // Best-effort per-VA advisory lock — a no-op in this mock (no raw SQL); the
  // serialization itself is proven in the dedicated concurrency suite.
  acquireVaSlotLockForCreator: async () => {},
}));

vi.mock("@/lib/notification-service", () => ({
  createNotification: (...a: unknown[]) => h.createNotification(...a),
}));

vi.mock("@/lib/va/warmup-reminder", () => ({
  cancelVaWarmupReminderJobs: (...a: unknown[]) => h.cancelVaWarmupReminderJobs(...a),
  scheduleVaWarmupRemindersForUltraPost: (...a: unknown[]) =>
    h.scheduleVaWarmupRemindersForUltraPost(...a),
}));

vi.mock("@/lib/admin-recipients", () => ({
  adminRecipients: (...a: unknown[]) => h.adminRecipients(...a),
}));

vi.mock("@/lib/email/outbox", () => ({
  enqueueEmail: (...a: unknown[]) => h.enqueueEmail(...a),
}));

vi.mock("@/lib/email/brand", () => ({ emailShell: (s: string) => s }));
vi.mock("@/lib/email/video-card", () => ({ escapeHtml: (s: string) => s }));

// Partial-mock the pure scheduler: everything real, EXCEPT onBrandApproval which
// passes through to the real impl unless a test injects `onBrandApprovalImpl`
// (used only to force the otherwise-unreachable NoQualifyingSlotError branch).
vi.mock("@/lib/va/schedule", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/va/schedule")>();
  return {
    ...actual,
    onBrandApproval: (input: Parameters<typeof actual.onBrandApproval>[0]) =>
      h.onBrandApprovalImpl
        ? h.onBrandApprovalImpl(input)
        : actual.onBrandApproval(input),
  };
});

import { dispatchUltraPost } from "@/lib/ultra/dispatch";
import {
  buildDayGrids,
  onBrandApproval,
  instantToLocal,
  NoQualifyingSlotError,
  type VaShiftProfile,
  type CampaignSlot,
} from "@/lib/va/schedule";

import {
  activeTrialPlanFields,
  ENTITLED_PLAN_FIELDS,
  lapsedManagedCreator,
} from "@/lib/va/__tests__/fixtures/managed-fulfilment";
// ─── Fixtures ────────────────────────────────────────────────────────────────
const POST_ID = "post-abc";
const CAMPAIGN_ID = "camp-1";
const CREATOR_ID = "creator-1";
const VA_ID = "va-1";
const TZ = "America/Los_Angeles";
const MIN = 60_000;

// 2026-07-08T15:00:00Z = 08:00 local PDT (UTC−7) → well before the 09:00 shift
// start, so the first grid slot (09:00 local) is warmup-doable and qualifies.
const NOW = new Date("2026-07-08T15:00:00.000Z");

const PROFILE: VaShiftProfile = {
  timezone: TZ,
  shiftStartMin: 9 * 60, // 09:00
  shiftEndMin: 17 * 60, // 17:00
  breaks: [],
  vaMinGapMin: 15,
  warmupPreMin: 10,
  warmupPostMin: 5,
};

const CAMPAIGNS: readonly CampaignSlot[] = [
  {
    campaignId: CAMPAIGN_ID,
    creatorId: CREATOR_ID,
    dailyVideos: 1,
    intervalMin: 120,
    accountKey: CAMPAIGN_ID,
  },
];

function toDateISO(now: Date, tz: string): string {
  const { cal } = instantToLocal(now, tz);
  const p = (n: number) => String(n).padStart(2, "0");
  return `${cal.year}-${p(cal.month)}-${p(cal.day)}`;
}

// The exact slot the real scheduler yields for THIS post/campaign/now — computed
// with the identical inputs dispatch feeds (videoId = postId seeds the jitter).
const EXPECTED_SLOT = onBrandApproval({
  campaignId: CAMPAIGN_ID,
  videoId: POST_ID,
  grids: buildDayGrids(PROFILE, CAMPAIGNS, toDateISO(NOW, TZ)),
  placedTimesUtc: [],
  lastPostOnAccountUtc: null,
  nowUtc: NOW,
  profile: PROFILE,
});

const CTX = {
  vaUserId: VA_ID,
  vpnRegion: "us-west",
  creatorUserId: CREATOR_ID,
  campaignId: CAMPAIGN_ID,
  profile: PROFILE,
  campaigns: CAMPAIGNS,
  placedTimesUtc: [] as readonly Date[],
  lastPostOnAccountUtc: null as Date | null,
};

// Stateful DB model of the one post's status transition.
const db = { postStatus: "PENDING_APPROVAL" as string, lostCas: false };

function guardRow() {
  return {
    id: POST_ID,
    userId: CREATOR_ID,
    campaignId: CAMPAIGN_ID,
    videoId: "vid-1",
    status: db.postStatus,
    // Brand-ready footage state: editor finished (creativePhase FEEDBACK,
    // editorState DONE) so the Inc 9 footage-readiness guard passes.
    creativePhase: "FEEDBACK",
    editorState: "DONE",
    // ROSTERED creator (spec Q17: dispatch gates on MEMBERSHIP, not the plan).
    user: { managedByVa: { id: "va-assignment-1" }, ...ENTITLED_PLAN_FIELDS },
    // isBrandSponsoredCampaign(campaign) === true
    campaign: { brandId: "brand-1", brand: { orgType: "BRAND" } },
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  h.onBrandApprovalImpl = null;
  db.postStatus = "PENDING_APPROVAL";
  db.lostCas = false;

  h.scheduledPostFindUnique.mockImplementation(async () => guardRow());

  h.scheduledPostUpdateMany.mockImplementation(async (args: {
    where: { status?: string };
    data?: Record<string, unknown>;
  }) => {
    // Claim: PENDING_APPROVAL → SCHEDULED
    if (args.where.status === "PENDING_APPROVAL") {
      if (db.lostCas) {
        // A concurrent winner already committed just before our CAS.
        db.postStatus = "SCHEDULED";
        return { count: 0 };
      }
      if (db.postStatus === "PENDING_APPROVAL") {
        db.postStatus = "SCHEDULED";
        return { count: 1 };
      }
      return { count: 0 };
    }
    // Rollback: SCHEDULED → PENDING_APPROVAL
    if (args.where.status === "SCHEDULED") {
      db.postStatus = "PENDING_APPROVAL";
      return { count: 1 };
    }
    return { count: 0 };
  });

  h.loadUltraScheduleContext.mockResolvedValue(CTX);
  h.postQueueAdd.mockResolvedValue({ id: "job" });
  h.postTargetUpdateMany.mockResolvedValue({ count: 1 });
  h.vaWarmupTaskUpsert.mockResolvedValue({});
  h.vaWarmupTaskDeleteMany.mockResolvedValue({ count: 2 });
  // Inc 9 / W2: mintWarmupTasks now also fires a MISSED-scoped reset updateMany
  // (a no-op here — no MISSED rows). Default it so the mint step runs cleanly.
  h.vaWarmupTaskUpdateMany.mockResolvedValue({ count: 0 });
  h.enqueuePostReminder.mockResolvedValue(undefined);
  h.cancelPostReminderJob.mockResolvedValue(undefined);
  h.cancelVaWarmupReminderJobs.mockResolvedValue(undefined);
  h.scheduleVaWarmupRemindersForUltraPost.mockResolvedValue(undefined);
  h.createNotification.mockResolvedValue({ ok: true });
  h.adminRecipients.mockResolvedValue([]);
  h.enqueueEmail.mockResolvedValue({ outboxId: "o1", deduped: false });
});

// ─── Sanity: fixture actually produces a valid future slot ───────────────────
describe("fixture", () => {
  it("EXPECTED_SLOT is the 09:00-local first grid slot, in the future", () => {
    // 09:00 PDT = 16:00Z, plus deterministic ±3-min jitter.
    expect(EXPECTED_SLOT.getTime()).toBeGreaterThan(NOW.getTime());
    const driftMin = Math.abs(
      EXPECTED_SLOT.getTime() - new Date("2026-07-08T16:00:00.000Z").getTime(),
    ) / MIN;
    expect(driftMin).toBeLessThanOrEqual(3);
  });
});

// ─── Happy path ──────────────────────────────────────────────────────────────
describe("dispatchUltraPost — happy path", () => {
  it("assigns the onBrandApproval slot and returns ok", async () => {
    const res = await dispatchUltraPost({ postId: POST_ID, now: NOW });

    expect(res.ok).toBe(true);
    expect(res.reason).toBe("scheduled");
    expect(res.scheduledAt?.getTime()).toBe(EXPECTED_SLOT.getTime());
    expect(res.error).toBeUndefined();
  });

  it("atomically claims PENDING_APPROVAL→SCHEDULED with the grid slot + stamps", async () => {
    await dispatchUltraPost({ postId: POST_ID, now: NOW });

    const claim = h.scheduledPostUpdateMany.mock.calls.find(
      (c) => (c[0] as { where: { status?: string } }).where.status === "PENDING_APPROVAL",
    );
    expect(claim).toBeDefined();
    const arg = claim![0] as {
      where: { id: string; status: string };
      data: {
        status: string;
        scheduledAt: Date;
        publishJobId: string;
        rejectionReason: null;
        vaDecidedAt: Date;
      };
    };
    expect(arg.where).toEqual({
      id: POST_ID,
      status: "PENDING_APPROVAL",
      creativePhase: "FEEDBACK",
      editorState: "DONE",
      videoId: "vid-1",
    });
    expect(arg.data.status).toBe("SCHEDULED");
    expect(arg.data.scheduledAt.getTime()).toBe(EXPECTED_SLOT.getTime());
    expect(arg.data.vaDecidedAt.getTime()).toBe(NOW.getTime());
    expect(arg.data.rejectionReason).toBeNull();
    expect(arg.data.publishJobId).toMatch(new RegExp(`^post-${POST_ID}-\\d+$`));
  });

  it("enqueues EXACTLY ONE publish job with delay = slot − now and the CAS jobId", async () => {
    await dispatchUltraPost({ postId: POST_ID, now: NOW });

    expect(h.postQueueAdd).toHaveBeenCalledTimes(1);
    const [name, data, opts] = h.postQueueAdd.mock.calls[0] as [
      string,
      { scheduledPostId: string },
      { delay: number; jobId: string },
    ];
    expect(name).toBe("publish-post");
    expect(data).toEqual({ scheduledPostId: POST_ID });
    expect(opts.delay).toBe(EXPECTED_SLOT.getTime() - NOW.getTime());

    // The enqueue jobId MUST equal the publishJobId written by the atomic claim
    // (the CAS invariant that dedups the BullMQ job against a replay).
    const claim = h.scheduledPostUpdateMany.mock.calls.find(
      (c) => (c[0] as { where: { status?: string } }).where.status === "PENDING_APPROVAL",
    )![0] as { data: { publishJobId: string } };
    expect(opts.jobId).toBe(claim.data.publishJobId);
  });

  it("UPSERTs EXACTLY TWO VaWarmupTask rows: PRE [slot−10,slot], POST [slot,slot+5]", async () => {
    await dispatchUltraPost({ postId: POST_ID, now: NOW });

    expect(h.vaWarmupTaskUpsert).toHaveBeenCalledTimes(2);

    type UpsertArg = {
      where: { scheduledPostId_kind: { scheduledPostId: string; kind: string } };
      create: {
        scheduledPostId: string;
        vaUserId: string;
        kind: string;
        windowStart: Date;
        windowEnd: Date;
        status: string;
      };
      update: { windowStart: Date; windowEnd: Date; vaUserId: string };
    };
    const calls = h.vaWarmupTaskUpsert.mock.calls.map((c) => c[0] as UpsertArg);
    const pre = calls.find((c) => c.where.scheduledPostId_kind.kind === "PRE");
    const post = calls.find((c) => c.where.scheduledPostId_kind.kind === "POST");

    expect(pre).toBeDefined();
    expect(post).toBeDefined();

    // PRE window
    expect(pre!.where.scheduledPostId_kind.scheduledPostId).toBe(POST_ID);
    expect(pre!.create.vaUserId).toBe(VA_ID);
    expect(pre!.create.status).toBe("PENDING");
    expect(pre!.create.windowStart.getTime()).toBe(EXPECTED_SLOT.getTime() - 10 * MIN);
    expect(pre!.create.windowEnd.getTime()).toBe(EXPECTED_SLOT.getTime());

    // POST window
    expect(post!.create.vaUserId).toBe(VA_ID);
    expect(post!.create.windowStart.getTime()).toBe(EXPECTED_SLOT.getTime());
    expect(post!.create.windowEnd.getTime()).toBe(EXPECTED_SLOT.getTime() + 5 * MIN);

    // Upsert (not create) — the idempotent path also re-times via `update`.
    expect(pre!.update.windowStart.getTime()).toBe(EXPECTED_SLOT.getTime() - 10 * MIN);
    expect(pre!.update.windowEnd.getTime()).toBe(EXPECTED_SLOT.getTime());
  });

  it("promotes the post's targets PENDING_APPROVAL→SCHEDULED", async () => {
    await dispatchUltraPost({ postId: POST_ID, now: NOW });
    expect(h.postTargetUpdateMany).toHaveBeenCalledTimes(1);
    expect(h.postTargetUpdateMany.mock.calls[0][0]).toEqual({
      where: { scheduledPostId: POST_ID, status: "PENDING_APPROVAL" },
      data: { status: "SCHEDULED" },
    });
  });
});

// ─── Non-brand ULTRA post gets the FULL managed treatment (debrand) ──────────
describe("dispatchUltraPost — non-brand ULTRA post (owner debrand)", () => {
  // TEST 9: an ULTRA creator's OWN / community campaign (no brand) must dispatch
  // exactly like a brand one — atomic claim WITH vaGridManaged:true, grid slot,
  // exactly one publish job, exactly two warmup tasks, targets promoted. The old
  // isBrandSponsoredCampaign guard would have rejected this as "not-ultra".
  beforeEach(() => {
    h.scheduledPostFindUnique.mockImplementation(async () => ({
      ...guardRow(),
      // No brand at all — the creator's OWN campaign.
      campaign: { brandId: null, brand: null },
    }));
  });

  it("claims PENDING_APPROVAL→SCHEDULED and STAMPS vaGridManaged:true", async () => {
    const res = await dispatchUltraPost({ postId: POST_ID, now: NOW });
    expect(res.ok).toBe(true);
    expect(res.reason).toBe("scheduled");

    const claim = h.scheduledPostUpdateMany.mock.calls.find(
      (c) => (c[0] as { where: { status?: string } }).where.status === "PENDING_APPROVAL",
    );
    expect(claim).toBeDefined();
    const arg = claim![0] as {
      data: { status: string; scheduledAt: Date; vaGridManaged: boolean; vaDecidedAt: Date };
    };
    expect(arg.data.status).toBe("SCHEDULED");
    expect(arg.data.vaGridManaged).toBe(true);
    expect(arg.data.scheduledAt.getTime()).toBe(EXPECTED_SLOT.getTime());
    expect(arg.data.vaDecidedAt.getTime()).toBe(NOW.getTime());
  });

  it("mints EXACTLY TWO warmup tasks, promotes targets, and enqueues ONE publish job", async () => {
    await dispatchUltraPost({ postId: POST_ID, now: NOW });
    expect(h.vaWarmupTaskUpsert).toHaveBeenCalledTimes(2);
    expect(h.postTargetUpdateMany).toHaveBeenCalledTimes(1);
    expect(h.postQueueAdd).toHaveBeenCalledTimes(1);
  });
});

// ─── Idempotency ─────────────────────────────────────────────────────────────
describe("dispatchUltraPost — idempotency", () => {
  it("re-dispatching the SAME post creates NO 2nd job and NO duplicate tasks (status guard)", async () => {
    const first = await dispatchUltraPost({ postId: POST_ID, now: NOW });
    expect(first.ok).toBe(true);

    // State is now SCHEDULED (flipped by the stateful updateMany mock).
    const second = await dispatchUltraPost({ postId: POST_ID, now: NOW });

    expect(second.ok).toBe(false);
    expect(second.reason).toBe("already-dispatched");
    expect(second.error).toMatch(/SCHEDULED/);

    // Exactly one job + two tasks across BOTH attempts.
    expect(h.postQueueAdd).toHaveBeenCalledTimes(1);
    expect(h.vaWarmupTaskUpsert).toHaveBeenCalledTimes(2);
    // The 2nd attempt short-circuits at the status guard — never even loads ctx.
    expect(h.loadUltraScheduleContext).toHaveBeenCalledTimes(1);
    // And never re-runs the claim (only the first attempt's PENDING_APPROVAL CAS).
    const claims = h.scheduledPostUpdateMany.mock.calls.filter(
      (c) => (c[0] as { where: { status?: string } }).where.status === "PENDING_APPROVAL",
    );
    expect(claims).toHaveLength(1);
  });

  it("a LOST atomic-claim (CAS count 0) enqueues nothing and mints nothing", async () => {
    db.lostCas = true; // guard sees PENDING, but the claim loses the race.

    const res = await dispatchUltraPost({ postId: POST_ID, now: NOW });

    expect(res.ok).toBe(false);
    expect(res.reason).toBe("already-dispatched");
    // No publish job, no target promotion, no warmup tasks on the losing path.
    expect(h.postQueueAdd).not.toHaveBeenCalled();
    expect(h.postTargetUpdateMany).not.toHaveBeenCalled();
    expect(h.vaWarmupTaskUpsert).not.toHaveBeenCalled();
  });
});

// ─── Guards short-circuit BEFORE any scheduling ──────────────────────────────
describe("dispatchUltraPost — guards", () => {
  it("non-ULTRA creator falls back (not-ultra) without scheduling", async () => {
    h.scheduledPostFindUnique.mockResolvedValue({
      ...guardRow(),
      user: {
        plan: "MAX",
        trialEndsAt: null,
        stripeSubscriptionId: null,
        trialDecisionMade: true,
      },
    });

    const res = await dispatchUltraPost({ postId: POST_ID, now: NOW });
    expect(res.ok).toBe(false);
    expect(res.reason).toBe("not-ultra");
    expect(h.loadUltraScheduleContext).not.toHaveBeenCalled();
    expect(h.postQueueAdd).not.toHaveBeenCalled();
    expect(h.scheduledPostUpdateMany).not.toHaveBeenCalled();
  });

  it("LAPSED-TRIAL rostered creator falls back (not-ultra) — entitlement expired", async () => {
    // Membership is intact and the row still reads plan "MAX" (135 of the 140
    // real MAX rows are trial-created), so a membership-only guard would have
    // dispatched this into the staff chain forever. effectivePlan resolves it
    // to FREE, so dispatch must decline and leave the post on the legacy path.
    h.scheduledPostFindUnique.mockResolvedValue({
      ...guardRow(),
      user: lapsedManagedCreator(),
    });

    const res = await dispatchUltraPost({ postId: POST_ID, now: NOW });
    expect(res.ok).toBe(false);
    expect(res.reason).toBe("not-ultra");
    expect(h.loadUltraScheduleContext).not.toHaveBeenCalled();
    expect(h.postQueueAdd).not.toHaveBeenCalled();
    expect(h.scheduledPostUpdateMany).not.toHaveBeenCalled();
  });

  it("rostered creator on an ACTIVE trial still dispatches (entitled)", async () => {
    h.scheduledPostFindUnique.mockResolvedValue({
      ...guardRow(),
      user: {
        managedByVa: { id: "va-assignment-1" },
        ...activeTrialPlanFields(),
      },
    });

    const res = await dispatchUltraPost({ postId: POST_ID, now: NOW });
    expect(res.ok).toBe(true);
  });

  it("post with no video short-circuits (no-video) without scheduling", async () => {
    h.scheduledPostFindUnique.mockResolvedValue({ ...guardRow(), videoId: null });

    const res = await dispatchUltraPost({ postId: POST_ID, now: NOW });
    expect(res.ok).toBe(false);
    expect(res.reason).toBe("no-video");
    expect(h.postQueueAdd).not.toHaveBeenCalled();
    expect(h.vaWarmupTaskUpsert).not.toHaveBeenCalled();
  });
});

// ─── NoQualifyingSlotError is caught, surfaced, and alerted — never thrown ────
describe("dispatchUltraPost — no qualifying slot", () => {
  it("maps NoQualifyingSlotError to { reason: 'no-slot' } and fires an admin alert", async () => {
    h.onBrandApprovalImpl = () => {
      throw new NoQualifyingSlotError(CAMPAIGN_ID, POST_ID, 14);
    };
    h.adminRecipients.mockResolvedValue(["ops@example.com"]);

    // Must NOT reject — the choke point never throws to the approval handler.
    const res = await dispatchUltraPost({ postId: POST_ID, now: NOW });

    expect(res.ok).toBe(false);
    expect(res.reason).toBe("no-slot");
    expect(res.error).toMatch(/slot|capacity/i);

    // The post stays PENDING_APPROVAL (retryable): no claim, no job, no tasks.
    expect(db.postStatus).toBe("PENDING_APPROVAL");
    expect(h.postQueueAdd).not.toHaveBeenCalled();
    expect(h.vaWarmupTaskUpsert).not.toHaveBeenCalled();
    const claims = h.scheduledPostUpdateMany.mock.calls.filter(
      (c) => (c[0] as { where: { status?: string } }).where.status === "PENDING_APPROVAL",
    );
    expect(claims).toHaveLength(0);

    // Admin ops alert emailed (deduped per post+recipient).
    expect(h.enqueueEmail).toHaveBeenCalledTimes(1);
    const emailArg = h.enqueueEmail.mock.calls[0][0] as {
      to: string;
      messageKey: string;
    };
    expect(emailArg.to).toBe("ops@example.com");
    expect(emailArg.messageKey).toContain(POST_ID);
  });
});
