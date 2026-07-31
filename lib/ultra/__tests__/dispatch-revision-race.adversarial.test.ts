/**
 * lib/ultra/__tests__/dispatch-revision-race.adversarial.test.ts — S2.
 *
 * The pre-tx footage-readiness GUARD (dispatch-footage-paused.adversarial.test.ts)
 * closes the read-time TOCTOU, but its read happens BEFORE the per-VA advisory
 * lock + ~6 context queries. A requestBrandRevision committing INSIDE that window
 * leaves status PENDING_APPROVAL (so a status-only claim would still win) while
 *   • resetting creativePhase → EDITING / editorState → NOT_STARTED, and
 *   • for an ULTRA SCRIPT row (Inc 8), CLEARING videoId.
 * The fix carries those readiness invariants INTO the atomic claim WHERE, so the
 * claim MISSES a revision-mutated row (count 0). On a lost claim the outcome is
 * disambiguated: still PENDING_APPROVAL + no longer brand-ready → a RETRYABLE
 * "not-ready" that NEVER alerts admin (the editor will re-finish the cut); any
 * other state → the existing already-dispatched path.
 *
 * Harness mirrors dispatch-footage-paused: REAL scheduler + REAL dispatch effects,
 * Prisma / queue / context-loader mocked. `scheduledPost.findUnique` returns the
 * pre-tx guard read on the 1st call and the post-lost-claim re-read on the 2nd, so
 * a revision landing between them is modeled faithfully (the mocked context loader
 * does NOT touch findUnique, so exactly those two reads occur).
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const h = vi.hoisted(() => ({
  scheduledPostFindUnique: vi.fn(),
  scheduledPostUpdateMany: vi.fn(),
  postTargetUpdateMany: vi.fn(),
  vaWarmupTaskUpsert: vi.fn(),
  vaWarmupTaskUpdateMany: vi.fn(),
  vaWarmupTaskDeleteMany: vi.fn(),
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
}));

vi.mock("@/lib/prisma", () => {
  const prismaObj = {
    scheduledPost: {
      findUnique: (...a: unknown[]) => h.scheduledPostFindUnique(...a),
      updateMany: (...a: unknown[]) => h.scheduledPostUpdateMany(...a),
    },
    postTarget: { updateMany: (...a: unknown[]) => h.postTargetUpdateMany(...a) },
    vaWarmupTask: {
      upsert: (...a: unknown[]) => h.vaWarmupTaskUpsert(...a),
      updateMany: (...a: unknown[]) => h.vaWarmupTaskUpdateMany(...a),
      deleteMany: (...a: unknown[]) => h.vaWarmupTaskDeleteMany(...a),
    },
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
vi.mock("@/lib/email/outbox", () => ({ enqueueEmail: (...a: unknown[]) => h.enqueueEmail(...a) }));
vi.mock("@/lib/email/brand", () => ({ emailShell: (s: string) => s }));
vi.mock("@/lib/email/video-card", () => ({ escapeHtml: (s: string) => s }));

import { dispatchUltraPost } from "@/lib/ultra/dispatch";
import {
  buildDayGrids,
  onBrandApproval,
  instantToLocal,
  type VaShiftProfile,
  type CampaignSlot,
} from "@/lib/va/schedule";

import { ENTITLED_PLAN_FIELDS } from "@/lib/va/__tests__/fixtures/managed-fulfilment";
const POST_ID = "post-rev";
const CAMPAIGN_ID = "camp-1";
const CREATOR_ID = "creator-1";
const VA_ID = "va-1";
const TZ = "America/Los_Angeles";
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
  { campaignId: CAMPAIGN_ID, creatorId: CREATOR_ID, dailyVideos: 1, intervalMin: 120, accountKey: CAMPAIGN_ID },
];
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

interface RowOverrides {
  status?: string;
  creativePhase?: string;
  editorState?: string;
  videoId?: string | null;
}
function row(overrides: RowOverrides = {}) {
  return {
    id: POST_ID,
    userId: CREATOR_ID,
    campaignId: CAMPAIGN_ID,
    videoId: overrides.videoId === undefined ? "vid-1" : overrides.videoId,
    status: overrides.status ?? "PENDING_APPROVAL",
    creativePhase: overrides.creativePhase ?? "FEEDBACK",
    editorState: overrides.editorState ?? "DONE",
    // ROSTERED creator (spec Q17: dispatch gates on MEMBERSHIP, not the plan).
    user: { managedByVa: { id: "va-assignment-1" }, ...ENTITLED_PLAN_FIELDS },
    campaign: { brandId: "brand-1", brand: { orgType: "BRAND" } },
  };
}

function claimAttempts(): number {
  return h.scheduledPostUpdateMany.mock.calls.filter(
    (c) => (c[0] as { where: { status?: string } }).where.status === "PENDING_APPROVAL",
  ).length;
}

beforeEach(() => {
  vi.clearAllMocks();
  h.loadUltraScheduleContext.mockResolvedValue(CTX);
  h.acquireVaSlotLockForCreator.mockResolvedValue(undefined);
  h.postQueueAdd.mockResolvedValue({ id: "job" });
  h.postTargetUpdateMany.mockResolvedValue({ count: 1 });
  h.vaWarmupTaskUpsert.mockResolvedValue({});
  h.vaWarmupTaskUpdateMany.mockResolvedValue({ count: 0 });
  h.vaWarmupTaskDeleteMany.mockResolvedValue({ count: 2 });
  h.enqueuePostReminder.mockResolvedValue(undefined);
  h.cancelPostReminderJob.mockResolvedValue(undefined);
  h.cancelVaWarmupReminderJobs.mockResolvedValue(undefined);
  h.scheduleVaWarmupRemindersForUltraPost.mockResolvedValue(undefined);
  h.createNotification.mockResolvedValue({ ok: true });
  // A recipient IS available — so "no admin alert" proves the code CHOSE not to
  // alert, not that there was nobody to email.
  h.adminRecipients.mockResolvedValue(["ops@example.com"]);
  h.enqueueEmail.mockResolvedValue({ outboxId: "o1", deduped: false });
});

describe("dispatchUltraPost — revision lands inside the claim window (S2)", () => {
  it("the atomic claim WHERE pins creativePhase/editorState/videoId (not just status)", async () => {
    h.scheduledPostFindUnique.mockResolvedValue(row());
    h.scheduledPostUpdateMany.mockResolvedValue({ count: 1 });

    await dispatchUltraPost({ postId: POST_ID, now: NOW });

    const claim = h.scheduledPostUpdateMany.mock.calls[0][0] as {
      where: Record<string, unknown>;
    };
    expect(claim.where).toEqual({
      id: POST_ID,
      status: "PENDING_APPROVAL",
      creativePhase: "FEEDBACK",
      editorState: "DONE",
      videoId: "vid-1",
    });
  });

  it("revision (EDITING/NOT_STARTED) commits between guard read and claim → not-ready, nothing scheduled, NO alert", async () => {
    // 1st read (pre-tx guard) sees the still-ready row → passes the guard and
    // enters the locked tx. The claim then MISSES (revision mutated the row →
    // count 0). The 2nd read (re-read on lost claim) sees the revised state.
    h.scheduledPostFindUnique
      .mockResolvedValueOnce(row())
      .mockResolvedValueOnce(row({ creativePhase: "EDITING", editorState: "NOT_STARTED" }));
    h.scheduledPostUpdateMany.mockResolvedValue({ count: 0 });

    const res = await dispatchUltraPost({ postId: POST_ID, now: NOW });

    expect(res.ok).toBe(false);
    expect(res.reason).toBe("not-ready");
    expect(res.error).toMatch(/revision|not brand-ready/i);

    // The claim WAS attempted (the guard passed) but MISSED — so nothing else in
    // the atomic unit ran, and nothing after the tx ran.
    expect(claimAttempts()).toBe(1);
    expect(h.postTargetUpdateMany).not.toHaveBeenCalled();
    expect(h.vaWarmupTaskUpsert).not.toHaveBeenCalled();
    expect(h.postQueueAdd).not.toHaveBeenCalled();

    // DECISIVE: a mid-revision approve is NOT an ops failure — it must never page
    // admin (contrast with the genuine no-slot path, which does).
    expect(h.adminRecipients).not.toHaveBeenCalled();
    expect(h.enqueueEmail).not.toHaveBeenCalled();
  });

  it("null-videoId variant (Ultra SCRIPT row revision cleared the video) → not-ready, no videoless schedule", async () => {
    // brand-decision clears an Ultra script row's videoId on revision. The guard
    // read still had a video (race), but the claim's videoId pin misses once it is
    // null → count 0 → the re-read shows the videoless, mid-revision row.
    h.scheduledPostFindUnique
      .mockResolvedValueOnce(row())
      .mockResolvedValueOnce(
        row({ creativePhase: "NOT_STARTED", editorState: "NOT_STARTED", videoId: null }),
      );
    h.scheduledPostUpdateMany.mockResolvedValue({ count: 0 });

    const res = await dispatchUltraPost({ postId: POST_ID, now: NOW });

    expect(res.ok).toBe(false);
    expect(res.reason).toBe("not-ready");
    // Never scheduled a row with a null videoId (the worker would break on it).
    expect(h.postQueueAdd).not.toHaveBeenCalled();
    expect(h.postTargetUpdateMany).not.toHaveBeenCalled();
    expect(h.vaWarmupTaskUpsert).not.toHaveBeenCalled();
    expect(h.enqueueEmail).not.toHaveBeenCalled();
  });

  it("a genuinely already-claimed loser (re-read shows SCHEDULED, still ready) stays 'already-dispatched', NOT 'not-ready'", async () => {
    // Distinct from the revision race: here the claim missed because a concurrent
    // dispatch WON (status moved to SCHEDULED). The disambiguation must keep the
    // already-dispatched outcome so the two causes are never conflated.
    h.scheduledPostFindUnique
      .mockResolvedValueOnce(row())
      .mockResolvedValueOnce(row({ status: "SCHEDULED" }));
    h.scheduledPostUpdateMany.mockResolvedValue({ count: 0 });

    const res = await dispatchUltraPost({ postId: POST_ID, now: NOW });

    expect(res.ok).toBe(false);
    expect(res.reason).toBe("already-dispatched");
    expect(res.reason).not.toBe("not-ready");
    expect(h.enqueueEmail).not.toHaveBeenCalled();
  });

  it("positive control — a still-ready post whose claim WINS schedules to the grid slot", async () => {
    h.scheduledPostFindUnique.mockResolvedValue(row());
    h.scheduledPostUpdateMany.mockResolvedValue({ count: 1 });

    const res = await dispatchUltraPost({ postId: POST_ID, now: NOW });

    expect(res.ok).toBe(true);
    expect(res.reason).toBe("scheduled");
    expect(res.scheduledAt?.getTime()).toBe(EXPECTED_SLOT.getTime());
    expect(claimAttempts()).toBe(1);
    expect(h.postTargetUpdateMany).toHaveBeenCalledTimes(1);
    expect(h.vaWarmupTaskUpsert).toHaveBeenCalledTimes(2);
    expect(h.postQueueAdd).toHaveBeenCalledTimes(1);
  });
});
