/**
 * lib/ultra/__tests__/dispatch-never-throws.test.ts
 *
 * dispatchUltraPost is contractually NON-THROWING: every failure resolves to a
 * DispatchUltraResult so handleApprovalDecision (the approval choke point) can
 * never crash on it. This suite pins the HARDEST version of that contract — the
 * side-effect that reports failures (alertAdminDispatchFailed) itself throws:
 *
 *   1. post-commit enqueue fails AND the ops alert rejects → SELF-HEAL still
 *      wins: dispatch swallows the alert (guarded .catch) and returns ok — the
 *      post is genuinely SCHEDULED, recover-scheduled re-enqueues the job.
 *   2. an in-tx write fails AND the ops alert rejects → dispatch returns a
 *      retryable { ok:false }, never propagating the alert's rejection.
 *
 * dispatch-effects is fully mocked here (mint/refire are no-ops; the alert is
 * rejected) so the test targets ONLY dispatch's own guard rails. The scheduler
 * (lib/va/schedule) is REAL so the pipeline reaches the post-commit path.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const h = vi.hoisted(() => ({
  throwOnPromote: false,
  refireReminders: vi.fn(),
  alertAdminDispatchFailed: vi.fn(),
  postQueueAdd: vi.fn(),
  publishPostEvent: vi.fn(),
  loadUltraScheduleContext: vi.fn(),
}));

interface PostRow {
  id: string;
  status: string;
  scheduledAt: Date | null;
  publishJobId: string | null;
  vaDecidedAt: Date | null;
  rejectionReason: string | null;
  userId: string;
  campaignId: string;
  videoId: string | null;
  creativePhase: string;
  editorState: string;
  user: unknown;
  campaign: unknown;
}
interface TargetRow {
  id: string;
  scheduledPostId: string;
  status: string;
}
const store = vi.hoisted(() => ({
  post: null as unknown,
  targets: [] as unknown[],
}));

vi.mock("@/lib/prisma", () => {
  const eq = (a: unknown, b: unknown) =>
    a instanceof Date && b instanceof Date ? a.getTime() === b.getTime() : a === b;
  const prisma = {
    scheduledPost: {
      findUnique: vi.fn(async ({ where }: { where: { id: string } }) => {
        const p = store.post as PostRow | null;
        return p && p.id === where.id ? { ...p } : null;
      }),
      updateMany: vi.fn(
        async ({
          where,
          data,
        }: {
          where: Record<string, unknown>;
          data: Record<string, unknown>;
        }) => {
          const p = store.post as PostRow | null;
          if (!p) return { count: 0 };
          const matches = Object.entries(where).every(([k, v]) =>
            eq((p as unknown as Record<string, unknown>)[k], v),
          );
          if (!matches) return { count: 0 };
          Object.assign(p, data);
          return { count: 1 };
        },
      ),
    },
    postTarget: {
      updateMany: vi.fn(
        async ({
          where,
          data,
        }: {
          where: { scheduledPostId: string; status: string };
          data: { status: string };
        }) => {
          // TOMBSTONE (2026-08-08): the in-tx fault injection used to sit on
          // `mintWarmupTasks` (the third leg of the transaction). That leg was
          // deleted with the in-app warmup product, so the injection moved to
          // the target promotion — still an in-tx write, still proving the
          // failure is reported (alert attempted) and never propagates.
          if (h.throwOnPromote) throw new Error("db write failed");
          let count = 0;
          for (const t of store.targets as TargetRow[]) {
            if (t.scheduledPostId === where.scheduledPostId && t.status === where.status) {
              t.status = data.status;
              count++;
            }
          }
          return { count };
        },
      ),
    },
    // Minimal tx: run the callback with the same client; a throw propagates
    // (dispatch's own catch handles rollback semantics for the caller).
    $transaction: vi.fn(async (fn: (tx: unknown) => Promise<unknown>) => fn(prisma)),
  };
  return { prisma };
});

vi.mock("@/lib/queue", () => ({
  postQueue: { add: (...a: unknown[]) => h.postQueueAdd(...a) },
}));
vi.mock("@/lib/redis-pubsub", () => ({
  publishPostEvent: (...a: unknown[]) => h.publishPostEvent(...a),
}));
vi.mock("@/lib/ultra/schedule-context", () => ({
  loadUltraScheduleContext: (...a: unknown[]) => h.loadUltraScheduleContext(...a),
  acquireVaSlotLockForCreator: async () => {},
}));
vi.mock("@/lib/ultra/dispatch-effects", () => ({
  refireReminders: (...a: unknown[]) => h.refireReminders(...a),
  alertAdminDispatchFailed: (...a: unknown[]) => h.alertAdminDispatchFailed(...a),
}));

import { dispatchUltraPost } from "@/lib/ultra/dispatch";
import type { VaShiftProfile, CampaignSlot } from "@/lib/va/schedule";

import { ENTITLED_PLAN_FIELDS } from "@/lib/va/__tests__/fixtures/managed-fulfilment";
const POST_ID = "post-nt";
const CAMPAIGN_ID = "camp-1";
const CREATOR_ID = "creator-1";
const VA_ID = "va-1";
const NOW = new Date("2026-07-08T15:00:00.000Z"); // 08:00 PDT → a 09:00 slot qualifies

const PROFILE: VaShiftProfile = {
  timezone: "America/Los_Angeles",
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

function seedHeldPost(): void {
  store.post = {
    id: POST_ID,
    status: "PENDING_APPROVAL",
    scheduledAt: null,
    publishJobId: null,
    vaDecidedAt: null,
    rejectionReason: null,
    userId: CREATOR_ID,
    campaignId: CAMPAIGN_ID,
    videoId: "vid-1",
    creativePhase: "FEEDBACK",
    editorState: "DONE",
    // ROSTERED creator (spec Q17: dispatch gates on MEMBERSHIP, not the plan).
    user: { managedByVa: { id: "va-assignment-1" }, ...ENTITLED_PLAN_FIELDS },
    campaign: { brandId: "brand-1", brand: { orgType: "BRAND" } },
  } satisfies PostRow;
  store.targets = [
    { id: "t1", scheduledPostId: POST_ID, status: "PENDING_APPROVAL" },
    { id: "t2", scheduledPostId: POST_ID, status: "PENDING_APPROVAL" },
  ] satisfies TargetRow[];
}

const postRow = () => store.post as PostRow;

beforeEach(() => {
  vi.clearAllMocks();
  seedHeldPost();
  h.loadUltraScheduleContext.mockResolvedValue(CTX);
  h.throwOnPromote = false;
  h.refireReminders.mockResolvedValue(undefined);
  h.postQueueAdd.mockResolvedValue({ id: "job" });
  // The failure-reporting side effect ITSELF throws for this whole suite.
  h.alertAdminDispatchFailed.mockRejectedValue(new Error("alert transport exploded"));
});

describe("dispatchUltraPost — never throws even when the ops alert throws", () => {
  it("post-commit enqueue fails AND the alert rejects → still self-heals to ok:true", async () => {
    h.postQueueAdd.mockRejectedValueOnce(new Error("redis down"));

    // Must RESOLVE (not reject) despite BOTH the enqueue and the alert failing.
    const res = await dispatchUltraPost({ postId: POST_ID, now: NOW });

    expect(res.ok).toBe(true);
    expect(res.scheduledAt).toBeInstanceOf(Date);
    // The committed unit stands — nothing was reverted.
    expect(postRow().status).toBe("SCHEDULED");
    expect(postRow().publishJobId).not.toBeNull();
    // The alert WAS attempted (and its rejection was swallowed by the guard).
    expect(h.alertAdminDispatchFailed).toHaveBeenCalledTimes(1);
  });

  it("an in-tx write fails AND the alert rejects → returns retryable ok:false, never propagates", async () => {
    // Fault the in-tx target promotion so the whole transaction throws.
    h.throwOnPromote = true;

    const res = await dispatchUltraPost({ postId: POST_ID, now: NOW });

    expect(res.ok).toBe(false);
    // Alert attempted for the tx failure; its rejection did not escape.
    expect(h.alertAdminDispatchFailed).toHaveBeenCalledTimes(1);
    // No publish job was enqueued for a failed unit.
    expect(h.postQueueAdd).not.toHaveBeenCalled();
  });
});
