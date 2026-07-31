/**
 * lib/ultra/__tests__/dispatch-footage-paused.adversarial.test.ts — Inc 9.
 *
 * Two confirmed dispatch-choke-point findings, proven at the SINGLE path every
 * Ultra brand approval flows through (`dispatchUltraPost`), so the guards also
 * cover the Discord/Slack webhook (which has no gate of its own) and defeat the
 * TOCTOU a snapshot-based on-site route gate cannot catch.
 *
 *   [0.0 — footage-readiness guard] A non-script Ultra-brand row sent back for
 *   revision keeps its videoId and STAYS PENDING_APPROVAL (status is orthogonal
 *   to creativePhase/editorState), so a live approve could otherwise schedule
 *   the STALE cut. Dispatch reads creativePhase/editorState FRESH and refuses
 *   anything that is not (FEEDBACK, DONE) with reason "not-ready" — no claim, no
 *   publish job, no warmup tasks, no admin alert; the post stays retryable.
 *
 *   [S.edge0 — paused campaign] A campaign paused to dailyVideos 0 drops off the
 *   VA roster → no grid. The OLD path let onBrandApproval throw a generic error
 *   that fired a misleading capacity alert on EVERY approval click. Dispatch now
 *   detects the paused campaign explicitly and returns a DISTINCT, NON-alerting
 *   "campaign-paused" outcome (actionable VA message, zero admin-alert spam);
 *   the post stays PENDING_APPROVAL.
 *
 * Harness mirrors dispatch.test.ts: the REAL pure scheduler + REAL dispatch
 * effects, with Prisma / queue / context-loader mocked. The advisory-lock helper
 * is a hoisted SPY so the S.bug0 dispatch-path wiring (lock acquired inside the
 * claim tx) is asserted here; its serialization is proven in the dedicated
 * slot-serialization concurrency suite.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

// ─── Hoisted mock fns ────────────────────────────────────────────────────────
const h = vi.hoisted(() => ({
  scheduledPostFindUnique: vi.fn(),
  scheduledPostUpdateMany: vi.fn(),
  postTargetUpdateMany: vi.fn(),
  vaWarmupTaskUpsert: vi.fn(),
  vaWarmupTaskDeleteMany: vi.fn(),
  vaWarmupTaskUpdateMany: vi.fn(),
  postQueueAdd: vi.fn(),
  enqueuePostReminder: vi.fn(),
  cancelPostReminderJob: vi.fn(),
  loadUltraScheduleContext: vi.fn(),
  acquireVaSlotLockForCreator: vi.fn(),
  publishPostEvent: vi.fn(),
  createNotification: vi.fn(),
  cancelVaWarmupReminderJobs: vi.fn(),
  scheduleVaWarmupRemindersForUltraPost: vi.fn(),
  adminRecipients: vi.fn(),
  enqueueEmail: vi.fn(),
  // per-test override for the pure scheduler's fill step (default: real impl)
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
    // Interactive tx: same mock as `tx`; a callback throw rejects (real rollback
    // discards the no-op writes — none happen before the guards here anyway).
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
  acquireVaSlotLockForCreator: (...a: unknown[]) => h.acquireVaSlotLockForCreator(...a),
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

// Partial-mock the pure scheduler: everything real EXCEPT onBrandApproval, which
// passes through unless a test injects `onBrandApprovalImpl` (used only to force
// the otherwise-hard-to-reach NoQualifyingSlotError contrast branch).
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

import { ENTITLED_PLAN_FIELDS } from "@/lib/va/__tests__/fixtures/managed-fulfilment";
// ─── Fixtures (identical geometry to dispatch.test.ts) ───────────────────────
const POST_ID = "post-abc";
const CAMPAIGN_ID = "camp-1";
const CREATOR_ID = "creator-1";
const VA_ID = "va-1";
const TZ = "America/Los_Angeles";

// 08:00 local PDT → before the 09:00 shift start, so the first grid slot
// (09:00 local) is warmup-doable and qualifies.
const NOW = new Date("2026-07-08T15:00:00.000Z");

const PROFILE: VaShiftProfile = {
  timezone: TZ,
  shiftStartMin: 9 * 60,
  shiftEndMin: 17 * 60,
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

const EXPECTED_SLOT = onBrandApproval({
  campaignId: CAMPAIGN_ID,
  videoId: POST_ID,
  grids: buildDayGrids(PROFILE, CAMPAIGNS, toDateISO(NOW, TZ)),
  placedTimesUtc: [],
  lastPostOnAccountUtc: null,
  nowUtc: NOW,
  profile: PROFILE,
});

// Full roster context (campaign present → NOT paused).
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

// Paused: the campaign was dropped from the roster (dailyVideos 0 → no slot).
const PAUSED_CTX = { ...CTX, campaigns: [] as readonly CampaignSlot[] };

const db = { postStatus: "PENDING_APPROVAL" as string };

interface RowOverrides {
  status?: string;
  creativePhase?: string;
  editorState?: string;
}

function guardRow(overrides: RowOverrides = {}) {
  return {
    id: POST_ID,
    userId: CREATOR_ID,
    campaignId: CAMPAIGN_ID,
    videoId: "vid-1",
    status: overrides.status ?? db.postStatus,
    // Default = brand-ready (editor finished). Overridden per footage test.
    creativePhase: overrides.creativePhase ?? "FEEDBACK",
    editorState: overrides.editorState ?? "DONE",
    user: { managedByVa: { id: "va-assignment-1" }, ...ENTITLED_PLAN_FIELDS },
    campaign: { brandId: "brand-1", brand: { orgType: "BRAND" } },
  };
}

/** The PENDING_APPROVAL → SCHEDULED atomic claim, only if it were reached. */
function stubClaim(): void {
  h.scheduledPostUpdateMany.mockImplementation(async (args: {
    where: { status?: string };
  }) => {
    if (args.where.status === "PENDING_APPROVAL") {
      db.postStatus = "SCHEDULED";
      return { count: 1 };
    }
    return { count: 0 };
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  db.postStatus = "PENDING_APPROVAL";
  h.onBrandApprovalImpl = null;

  h.scheduledPostFindUnique.mockImplementation(async () => guardRow());
  stubClaim();
  h.loadUltraScheduleContext.mockResolvedValue(CTX);
  h.acquireVaSlotLockForCreator.mockResolvedValue(undefined);
  h.postQueueAdd.mockResolvedValue({ id: "job" });
  h.postTargetUpdateMany.mockResolvedValue({ count: 1 });
  h.vaWarmupTaskUpsert.mockResolvedValue({});
  h.vaWarmupTaskDeleteMany.mockResolvedValue({ count: 2 });
  h.vaWarmupTaskUpdateMany.mockResolvedValue({ count: 0 });
  h.enqueuePostReminder.mockResolvedValue(undefined);
  h.cancelPostReminderJob.mockResolvedValue(undefined);
  h.cancelVaWarmupReminderJobs.mockResolvedValue(undefined);
  h.scheduleVaWarmupRemindersForUltraPost.mockResolvedValue(undefined);
  h.createNotification.mockResolvedValue({ ok: true });
  // A recipient IS available — so any assertion of "no admin alert" proves the
  // code chose NOT to alert, not merely that there was nobody to email.
  h.adminRecipients.mockResolvedValue(["ops@example.com"]);
  h.enqueueEmail.mockResolvedValue({ outboxId: "o1", deduped: false });
});

/** Count of PENDING_APPROVAL → SCHEDULED claim attempts. */
function claimAttempts(): number {
  return h.scheduledPostUpdateMany.mock.calls.filter(
    (c) => (c[0] as { where: { status?: string } }).where.status === "PENDING_APPROVAL",
  ).length;
}

// ══════════════════════════════════════════════════════════════════════════════
// [0.0] Footage-readiness guard — dispatch refuses a mid-revision post.
// ══════════════════════════════════════════════════════════════════════════════
describe("dispatchUltraPost — footage-readiness guard (finding 0.0)", () => {
  it("reads creativePhase + editorState FRESH (in the guard SELECT) so a concurrent revision is seen", async () => {
    await dispatchUltraPost({ postId: POST_ID, now: NOW });

    // The single fresh read of the row must fetch the footage state — that is
    // what makes the check race-proof against a just-committed requestBrandRevision.
    const select = (h.scheduledPostFindUnique.mock.calls[0][0] as {
      select: Record<string, unknown>;
    }).select;
    expect(select.creativePhase).toBe(true);
    expect(select.editorState).toBe(true);
    expect(select.status).toBe(true);
  });

  it("mid-revision (EDITING / NOT_STARTED) → { reason: 'not-ready' }, NOTHING scheduled, NO alert, stays PENDING_APPROVAL", async () => {
    h.scheduledPostFindUnique.mockResolvedValue(
      guardRow({ creativePhase: "EDITING", editorState: "NOT_STARTED" }),
    );

    const res = await dispatchUltraPost({ postId: POST_ID, now: NOW });

    expect(res.ok).toBe(false);
    expect(res.reason).toBe("not-ready");
    expect(res.error).toMatch(/revision|not brand-ready/i);

    // Short-circuits BEFORE the locked tx: no lock, no context, no claim, no
    // job, no target promotion, no warmup tasks. Post stays retryable.
    expect(h.acquireVaSlotLockForCreator).not.toHaveBeenCalled();
    expect(h.loadUltraScheduleContext).not.toHaveBeenCalled();
    expect(claimAttempts()).toBe(0);
    expect(h.postQueueAdd).not.toHaveBeenCalled();
    expect(h.postTargetUpdateMany).not.toHaveBeenCalled();
    expect(h.vaWarmupTaskUpsert).not.toHaveBeenCalled();
    expect(db.postStatus).toBe("PENDING_APPROVAL");

    // NOT an ops failure — a mid-revision approve must never page admin.
    expect(h.adminRecipients).not.toHaveBeenCalled();
    expect(h.enqueueEmail).not.toHaveBeenCalled();
  });

  it("FEEDBACK but editor NOT finished (editorState IN_PROGRESS) → still 'not-ready' (BOTH conditions required)", async () => {
    h.scheduledPostFindUnique.mockResolvedValue(
      guardRow({ creativePhase: "FEEDBACK", editorState: "IN_PROGRESS" }),
    );

    const res = await dispatchUltraPost({ postId: POST_ID, now: NOW });

    expect(res.ok).toBe(false);
    expect(res.reason).toBe("not-ready");
    expect(h.postQueueAdd).not.toHaveBeenCalled();
    expect(h.vaWarmupTaskUpsert).not.toHaveBeenCalled();
  });

  it("early phase (FILMING / DONE) → 'not-ready' (creativePhase must be exactly FEEDBACK)", async () => {
    h.scheduledPostFindUnique.mockResolvedValue(
      guardRow({ creativePhase: "FILMING", editorState: "DONE" }),
    );

    const res = await dispatchUltraPost({ postId: POST_ID, now: NOW });

    expect(res.ok).toBe(false);
    expect(res.reason).toBe("not-ready");
    expect(claimAttempts()).toBe(0);
  });

  it("brand-ready (FEEDBACK / DONE) is NOT over-rejected — it schedules to the grid slot", async () => {
    // Positive control: the guard is exactly (FEEDBACK && DONE); a ready post
    // must pass through to a real dispatch (proves the guard isn't a blanket block).
    const res = await dispatchUltraPost({ postId: POST_ID, now: NOW });

    expect(res.ok).toBe(true);
    expect(res.reason).toBe("scheduled");
    expect(res.scheduledAt?.getTime()).toBe(EXPECTED_SLOT.getTime());
    expect(claimAttempts()).toBe(1);
    expect(h.vaWarmupTaskUpsert).toHaveBeenCalledTimes(2);
    // And the per-VA advisory lock (S.bug0 dispatch path) was taken in the tx.
    expect(h.acquireVaSlotLockForCreator).toHaveBeenCalledWith(
      expect.anything(),
      CREATOR_ID,
    );
  });
});

// ══════════════════════════════════════════════════════════════════════════════
// [S.edge0] Paused campaign — distinct, NON-alerting outcome.
// ══════════════════════════════════════════════════════════════════════════════
describe("dispatchUltraPost — paused campaign (finding S.edge0)", () => {
  it("dailyVideos 0 (dropped from roster) → { reason: 'campaign-paused' }, NO admin alert, stays PENDING_APPROVAL", async () => {
    h.loadUltraScheduleContext.mockResolvedValue(PAUSED_CTX);

    const res = await dispatchUltraPost({ postId: POST_ID, now: NOW });

    expect(res.ok).toBe(false);
    expect(res.reason).toBe("campaign-paused");
    // Actionable VA-facing message that names the cause + the fix.
    expect(res.error).toMatch(/paused/i);
    expect(res.error).toMatch(/resume/i);

    // The roster read DID happen (that is how paused is detected), under the lock…
    expect(h.acquireVaSlotLockForCreator).toHaveBeenCalledTimes(1);
    expect(h.loadUltraScheduleContext).toHaveBeenCalledTimes(1);
    // …but the claim/promote/mint NEVER ran → nothing committed, fully retryable.
    expect(claimAttempts()).toBe(0);
    expect(h.postTargetUpdateMany).not.toHaveBeenCalled();
    expect(h.vaWarmupTaskUpsert).not.toHaveBeenCalled();
    expect(h.postQueueAdd).not.toHaveBeenCalled();
    expect(db.postStatus).toBe("PENDING_APPROVAL");

    // The DECISIVE property: a paused campaign is an intentional brand action,
    // NOT a capacity failure — the misleading admin capacity alert is SUPPRESSED.
    expect(h.adminRecipients).not.toHaveBeenCalled();
    expect(h.enqueueEmail).not.toHaveBeenCalled();
  });

  it("is DISTINCT from 'no-slot': paused never alerts, so it can't be masked as a capacity/backlog issue", async () => {
    // Guards against the anti-fix the refuter called out — re-labelling the
    // paused throw as NoQualifyingSlotError would STILL fire the admin alert and
    // mislabel a paused campaign as backlog. The outcome must be its own reason.
    h.loadUltraScheduleContext.mockResolvedValue(PAUSED_CTX);

    const res = await dispatchUltraPost({ postId: POST_ID, now: NOW });

    expect(res.reason).toBe("campaign-paused");
    expect(res.reason).not.toBe("no-slot");
    expect(h.enqueueEmail).not.toHaveBeenCalled();
  });

  it("repeated approval clicks on a paused campaign never spam the admin (no repeated alerts)", async () => {
    // dispatchUltraPost is human-triggered (each approval click), so the fix's
    // real value is that N clicks produce ZERO admin alerts — not one-per-click.
    h.loadUltraScheduleContext.mockResolvedValue(PAUSED_CTX);

    const results = await Promise.all([
      dispatchUltraPost({ postId: POST_ID, now: NOW }),
      dispatchUltraPost({ postId: POST_ID, now: NOW }),
      dispatchUltraPost({ postId: POST_ID, now: NOW }),
    ]);

    for (const r of results) {
      expect(r.ok).toBe(false);
      expect(r.reason).toBe("campaign-paused");
    }
    expect(h.enqueueEmail).not.toHaveBeenCalled();
    expect(h.adminRecipients).not.toHaveBeenCalled();
    // The post is never claimed across any of the attempts.
    expect(claimAttempts()).toBe(0);
    expect(db.postStatus).toBe("PENDING_APPROVAL");
  });

  it("a GENUINE no-slot (horizon exhausted, campaign PRESENT) still alerts — contrast with paused", async () => {
    // Same choke point, different cause: the campaign IS on the roster but the
    // scheduler finds no qualifying slot. That is a real capacity issue and MUST
    // page admin — proving the paused suppression is scoped, not a blanket mute.
    h.loadUltraScheduleContext.mockResolvedValue(CTX);
    h.onBrandApprovalImpl = () => {
      throw new NoQualifyingSlotError(CAMPAIGN_ID, POST_ID, 14);
    };

    const res = await dispatchUltraPost({ postId: POST_ID, now: NOW });

    expect(res.ok).toBe(false);
    expect(res.reason).toBe("no-slot");
    // The real capacity failure DID alert (contrast to paused).
    expect(h.adminRecipients).toHaveBeenCalledTimes(1);
    expect(h.enqueueEmail).toHaveBeenCalledTimes(1);
  });
});
