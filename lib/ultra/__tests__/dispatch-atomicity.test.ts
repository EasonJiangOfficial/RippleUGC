/**
 * lib/ultra/__tests__/dispatch-atomicity.test.ts — FIX 1 regression suite.
 *
 * Proves dispatchUltraPost's claim → promote-targets → mint-tasks writes are ONE
 * atomic unit and that a post-commit enqueue failure SELF-HEALS (never reverts):
 *
 *   (i)   postTarget promotion throws INSIDE the tx  → nothing commits: post
 *         stays PENDING_APPROVAL, targets stay PENDING_APPROVAL, no tasks, no job.
 *   (ii)  task upsert throws INSIDE the tx           → same all-or-nothing (the
 *         already-applied target promotion is ALSO rolled back).
 *   (iii) postQueue.add throws AFTER the tx commits  → SELF-HEAL: the committed
 *         unit STANDS (post + targets stay SCHEDULED, both tasks stay minted, NO
 *         deleteMany), an ops alert fires, and dispatch returns ok — the post is
 *         genuinely scheduled and recover-scheduled re-enqueues the missing job.
 *   (iv)  happy path                                 → exactly 2 tasks + 1 job +
 *         targets promoted, all committed together.
 *
 * The scheduler + dispatch-effects (mint / refire / alert) are REAL;
 * loadUltraScheduleContext is stubbed to a fixed context so the test targets the
 * transaction, and a small in-memory Prisma models a FAITHFUL interactive
 * transaction (snapshot on entry, restore on throw).
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const MIN = 60_000;

// ─── Fault switches + boundary spies (hoisted for the vi.mock factories). ──────
const h = vi.hoisted(() => ({
  throwOnPromote: false,
  throwOnUpsert: false,
  // Slot-unique P2002 injection for the dispatch re-snap retry (D3): the next
  // `slotConflictClaims` claim writes (data.status === "SCHEDULED") throw `slotP2002`
  // BEFORE mutating the store, so the tx rolls back clean and the bounded re-snap
  // loop re-runs the whole locked transaction.
  slotConflictClaims: 0,
  slotP2002: null as unknown,
  postQueueAdd: vi.fn(),
  enqueuePostReminder: vi.fn(),
  cancelPostReminderJob: vi.fn(),
  publishPostEvent: vi.fn(),
  createNotification: vi.fn(),
  cancelVaWarmupReminderJobs: vi.fn(),
  scheduleVaWarmupRemindersForUltraPost: vi.fn(),
  adminRecipients: vi.fn(),
  enqueueEmail: vi.fn(),
  loadUltraScheduleContext: vi.fn(),
}));

// ─── In-memory store (a single post + its two targets + warmup tasks). ─────────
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
interface WarmupRow {
  scheduledPostId: string;
  kind: string;
  vaUserId: string;
  windowStart: Date;
  windowEnd: Date;
  status: string;
}
const store = vi.hoisted(() => ({
  post: null as unknown,
  targets: [] as unknown[],
  warmupTasks: [] as unknown[],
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
          // Injected slot-unique P2002 on the CLAIM (the SCHEDULED write) → drives
          // the bounded re-snap retry. Thrown BEFORE any mutation so the tx rolls
          // back clean (nothing half-committed).
          if (h.slotConflictClaims > 0 && data.status === "SCHEDULED") {
            h.slotConflictClaims -= 1;
            throw h.slotP2002;
          }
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
          // Promote = PENDING_APPROVAL → SCHEDULED (the tx step that can fault).
          if (h.throwOnPromote && where.status === "PENDING_APPROVAL") {
            throw new Error("postTarget.updateMany failed (injected)");
          }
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
    vaWarmupTask: {
      upsert: vi.fn(
        async ({
          where,
          create,
        }: {
          where: { scheduledPostId_kind: { scheduledPostId: string; kind: string } };
          create: WarmupRow;
          update: Partial<WarmupRow>;
        }) => {
          if (h.throwOnUpsert) {
            throw new Error("vaWarmupTask.upsert failed (injected)");
          }
          const key = where.scheduledPostId_kind;
          const found = (store.warmupTasks as WarmupRow[]).find(
            (t) => t.scheduledPostId === key.scheduledPostId && t.kind === key.kind,
          );
          if (found) return { ...found };
          const row = { ...create };
          (store.warmupTasks as WarmupRow[]).push(row);
          return { ...row };
        },
      ),
      deleteMany: vi.fn(
        async ({ where }: { where: { scheduledPostId: string } }) => {
          const arr = store.warmupTasks as WarmupRow[];
          const before = arr.length;
          store.warmupTasks = arr.filter(
            (t) => t.scheduledPostId !== where.scheduledPostId,
          );
          return { count: before - (store.warmupTasks as WarmupRow[]).length };
        },
      ),
      // W2 MISSED-scoped reset: flip matching (scheduledPostId, kind, status)
      // rows' fields. Faithful — no MISSED rows are seeded here, so it is a no-op,
      // but it models the real delegate so the mint step runs unchanged.
      updateMany: vi.fn(
        async ({
          where,
          data,
        }: {
          where: { scheduledPostId: string; kind?: string; status?: string };
          data: Partial<WarmupRow>;
        }) => {
          let count = 0;
          for (const t of store.warmupTasks as WarmupRow[]) {
            if (
              t.scheduledPostId === where.scheduledPostId &&
              (where.kind === undefined || t.kind === where.kind) &&
              (where.status === undefined || t.status === where.status)
            ) {
              Object.assign(t, data);
              count += 1;
            }
          }
          return { count };
        },
      ),
    },
    // Faithful interactive tx: snapshot → run → restore-on-throw (real rollback).
    $transaction: vi.fn(async (fn: (tx: unknown) => Promise<unknown>) => {
      const snap = {
        post: store.post ? { ...(store.post as PostRow) } : null,
        targets: (store.targets as TargetRow[]).map((t) => ({ ...t })),
        warmupTasks: (store.warmupTasks as WarmupRow[]).map((t) => ({ ...t })),
      };
      try {
        return await fn(prisma);
      } catch (e) {
        store.post = snap.post;
        store.targets = snap.targets;
        store.warmupTasks = snap.warmupTasks;
        throw e;
      }
    }),
  };
  return { prisma };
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

import { Prisma } from "@prisma/client";
import { dispatchUltraPost } from "@/lib/ultra/dispatch";
import { prisma } from "@/lib/prisma";
import {
  buildDayGrids,
  onBrandApproval,
  instantToLocal,
  type VaShiftProfile,
  type CampaignSlot,
} from "@/lib/va/schedule";

import { ENTITLED_PLAN_FIELDS } from "@/lib/va/__tests__/fixtures/managed-fulfilment";
/** A slot-unique P2002 targeting the (renamed) partial index. */
function slotConflictP2002(): Prisma.PrismaClientKnownRequestError {
  return new Prisma.PrismaClientKnownRequestError("Unique constraint failed", {
    code: "P2002",
    clientVersion: "test",
    meta: { target: "ScheduledPost_campaignId_scheduledAt_vaGrid_active_key" },
  });
}

/** The mocked upsert spy (for asserting mint-then-delete call counts). */
const upsertSpy = prisma.vaWarmupTask.upsert as unknown as {
  mock: { calls: unknown[] };
};

// ─── Fixtures (mirror dispatch.test.ts so the real scheduler yields a slot). ───
const POST_ID = "post-atomic";
const CAMPAIGN_ID = "camp-1";
const CREATOR_ID = "creator-1";
const VA_ID = "va-1";
const NOW = new Date("2026-07-08T15:00:00.000Z"); // 08:00 PDT → 09:00 slot qualifies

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
  store.warmupTasks = [];
}

const postRow = () => store.post as PostRow;
const targetRows = () => store.targets as TargetRow[];
const warmupRows = () => store.warmupTasks as WarmupRow[];

beforeEach(() => {
  vi.clearAllMocks();
  h.throwOnPromote = false;
  h.throwOnUpsert = false;
  h.slotConflictClaims = 0;
  h.slotP2002 = slotConflictP2002();
  seedHeldPost();
  h.loadUltraScheduleContext.mockResolvedValue(CTX);
  h.postQueueAdd.mockResolvedValue({ id: "job" });
  h.enqueuePostReminder.mockResolvedValue(undefined);
  h.cancelPostReminderJob.mockResolvedValue(undefined);
  h.cancelVaWarmupReminderJobs.mockResolvedValue(undefined);
  h.scheduleVaWarmupRemindersForUltraPost.mockResolvedValue(undefined);
  h.createNotification.mockResolvedValue({ ok: true });
  h.adminRecipients.mockResolvedValue(["ops@example.com"]);
  h.enqueueEmail.mockResolvedValue({ outboxId: "o1", deduped: false });
});

// ─── (iv) Happy path: everything commits together. ─────────────────────────────
describe("dispatchUltraPost — atomic commit (happy path)", () => {
  it("mints EXACTLY 2 tasks, enqueues EXACTLY 1 job, and promotes both targets", async () => {
    const res = await dispatchUltraPost({ postId: POST_ID, now: NOW });

    expect(res.ok).toBe(true);
    expect(postRow().status).toBe("SCHEDULED");
    expect(warmupRows()).toHaveLength(2);
    expect(warmupRows().map((t) => t.kind).sort()).toEqual(["POST", "PRE"]);
    expect(h.postQueueAdd).toHaveBeenCalledTimes(1);
    expect(targetRows().every((t) => t.status === "SCHEDULED")).toBe(true);
    // Publish job id matches the persisted CAS token.
    const [, , opts] = h.postQueueAdd.mock.calls[0] as [unknown, unknown, { jobId: string }];
    expect(opts.jobId).toBe(postRow().publishJobId);
  });
});

// ─── (i) Target promotion throws inside the tx → nothing commits. ──────────────
describe("dispatchUltraPost — target promotion fails inside the tx", () => {
  it("rolls the claim back: post + targets stay PENDING_APPROVAL, no job, no tasks", async () => {
    h.throwOnPromote = true;
    const errSpy = vi.spyOn(console, "error").mockImplementation(() => {});

    const res = await dispatchUltraPost({ postId: POST_ID, now: NOW });

    expect(res.ok).toBe(false); // retryable
    expect(res.reason).toBeUndefined(); // a genuine tx failure, not a lost race
    // All-or-nothing: the claim was discarded with the tx.
    expect(postRow().status).toBe("PENDING_APPROVAL");
    expect(postRow().publishJobId).toBeNull();
    expect(postRow().vaDecidedAt).toBeNull();
    expect(postRow().scheduledAt).toBeNull();
    expect(targetRows().every((t) => t.status === "PENDING_APPROVAL")).toBe(true);
    expect(warmupRows()).toHaveLength(0);
    // No publish job on a failed unit; the failure is alerted for ops.
    expect(h.postQueueAdd).not.toHaveBeenCalled();
    expect(h.enqueueEmail).toHaveBeenCalledTimes(1);
    errSpy.mockRestore();
  });
});

// ─── (ii) Task upsert throws inside the tx → the promote is rolled back too. ───
describe("dispatchUltraPost — task minting fails inside the tx", () => {
  it("rolls back BOTH the claim and the already-applied target promotion", async () => {
    h.throwOnUpsert = true;
    const errSpy = vi.spyOn(console, "error").mockImplementation(() => {});

    const res = await dispatchUltraPost({ postId: POST_ID, now: NOW });

    expect(res.ok).toBe(false);
    expect(postRow().status).toBe("PENDING_APPROVAL");
    expect(postRow().publishJobId).toBeNull();
    // The decisive property: targets promoted earlier in the SAME tx are reverted.
    expect(targetRows().every((t) => t.status === "PENDING_APPROVAL")).toBe(true);
    expect(warmupRows()).toHaveLength(0);
    expect(h.postQueueAdd).not.toHaveBeenCalled();
    errSpy.mockRestore();
  });
});

// ─── (iii) Enqueue throws AFTER commit → SELF-HEAL: the committed unit STANDS. ─
describe("dispatchUltraPost — enqueue fails after the tx commits (self-heal)", () => {
  it("keeps post + targets SCHEDULED, both tasks minted (no deleteMany), alerts, returns ok", async () => {
    h.postQueueAdd.mockRejectedValueOnce(new Error("redis down"));
    const errSpy = vi.spyOn(console, "error").mockImplementation(() => {});

    const res = await dispatchUltraPost({ postId: POST_ID, now: NOW });

    // The committed unit is already CONSISTENT; only the BullMQ job is missing,
    // which recover-scheduled re-enqueues once overdue. So dispatch does NOT
    // revert — it reports success (the post IS scheduled).
    expect(res.ok).toBe(true);
    expect(res.scheduledAt).toBeInstanceOf(Date);
    // Nothing unwound: the whole atomic unit stands.
    expect(postRow().status).toBe("SCHEDULED");
    expect(postRow().publishJobId).not.toBeNull();
    expect(postRow().vaDecidedAt).toBeInstanceOf(Date);
    expect(targetRows().every((t) => t.status === "SCHEDULED")).toBe(true);
    // Both warmup tasks stay minted — the enqueue failure never deletes them.
    expect(warmupRows()).toHaveLength(2);
    expect(warmupRows().map((t) => t.kind).sort()).toEqual(["POST", "PRE"]);
    expect(upsertSpy.mock.calls).toHaveLength(2);
    expect(prisma.vaWarmupTask.deleteMany).not.toHaveBeenCalled();
    // Admin ops alert fired for the enqueue failure (recover-scheduled will heal).
    expect(h.enqueueEmail).toHaveBeenCalledTimes(1);
    const emailArg = h.enqueueEmail.mock.calls[0][0] as { messageKey: string };
    expect(emailArg.messageKey).toContain(POST_ID);
    errSpy.mockRestore();
  });
});

// ─── (v) Slot-conflict on the claim → bounded re-snap retry (D3). ──────────────
// The dispatch claim now STAMPS vaGridManaged (the row enters the managed
// protocol), so it can hit the partial slot-unique index. On that P2002 the WHOLE
// locked tx re-runs so the re-snap sees the now-committed sibling and picks a
// fresh slot. The real scheduler (dailyVideos 3) yields a DIFFERENT slot once a
// sibling occupies the first — proving the retry re-snaps, not blindly re-tries.
function toDateISO(now: Date, tz: string): string {
  const { cal } = instantToLocal(now, tz);
  const p = (n: number) => String(n).padStart(2, "0");
  return `${cal.year}-${p(cal.month)}-${p(cal.day)}`;
}
const RESNAP_CAMPAIGNS: readonly CampaignSlot[] = [
  { campaignId: CAMPAIGN_ID, creatorId: CREATOR_ID, dailyVideos: 3, intervalMin: 120, accountKey: CAMPAIGN_ID },
];
function resnapSlot(placed: readonly Date[]): Date {
  return onBrandApproval({
    campaignId: CAMPAIGN_ID,
    videoId: POST_ID,
    grids: buildDayGrids(PROFILE, RESNAP_CAMPAIGNS, toDateISO(NOW, PROFILE.timezone)),
    placedTimesUtc: placed,
    lastPostOnAccountUtc: null,
    nowUtc: NOW,
    profile: PROFILE,
  });
}
const RESNAP_FIRST = resnapSlot([]);
const RESNAP_SECOND = resnapSlot([RESNAP_FIRST]);
const CTX_RESNAP_1 = { ...CTX, campaigns: RESNAP_CAMPAIGNS, placedTimesUtc: [] as readonly Date[] };
const CTX_RESNAP_2 = {
  ...CTX,
  campaigns: RESNAP_CAMPAIGNS,
  placedTimesUtc: [RESNAP_FIRST] as readonly Date[],
};

/** Recorded (where,data) of every dispatch CLAIM (scheduledPost.updateMany). */
function claimCalls(): Array<{ data: { status: string; scheduledAt: Date } }> {
  return (
    prisma.scheduledPost.updateMany as unknown as {
      mock: { calls: Array<[{ data: { status: string; scheduledAt: Date } }]> };
    }
  ).mock.calls.map((c) => c[0]);
}

describe("dispatchUltraPost — one-shot slot-conflict on the claim (re-snap retry)", () => {
  it("a single P2002 re-snaps EXACTLY once and commits on a DIFFERENT slot", async () => {
    // Sanity: an occupied first slot forces the scheduler to a different second one.
    expect(RESNAP_SECOND.getTime()).not.toBe(RESNAP_FIRST.getTime());

    // Attempt 1: empty pool → picks RESNAP_FIRST, claim throws P2002.
    // Attempt 2: sibling placed → picks RESNAP_SECOND, claim commits.
    h.loadUltraScheduleContext
      .mockResolvedValueOnce(CTX_RESNAP_1)
      .mockResolvedValue(CTX_RESNAP_2);
    h.slotConflictClaims = 1;

    const res = await dispatchUltraPost({ postId: POST_ID, now: NOW });

    expect(res.ok).toBe(true);
    expect(res.scheduledAt?.getTime()).toBe(RESNAP_SECOND.getTime());

    // EXACTLY two claim attempts — the one that conflicted + the one that won.
    const calls = claimCalls();
    expect(calls).toHaveLength(2);
    // The re-snap picked a DIFFERENT slot the 2nd time (not a blind re-try).
    expect(calls[0].data.scheduledAt.getTime()).toBe(RESNAP_FIRST.getTime());
    expect(calls[1].data.scheduledAt.getTime()).toBe(RESNAP_SECOND.getTime());
    expect(calls[0].data.scheduledAt.getTime()).not.toBe(
      calls[1].data.scheduledAt.getTime(),
    );

    // The committed unit stands: post SCHEDULED at the re-snapped slot, both
    // warmup tasks minted, exactly one publish job.
    expect(postRow().status).toBe("SCHEDULED");
    expect(postRow().scheduledAt?.getTime()).toBe(RESNAP_SECOND.getTime());
    expect(warmupRows()).toHaveLength(2);
    expect(h.postQueueAdd).toHaveBeenCalledTimes(1);
    expect(h.slotConflictClaims).toBe(0);
  });
});

describe("dispatchUltraPost — persistent slot-conflict (bounded retry exhausts)", () => {
  it("every claim conflicts → bounded attempts, retryable error, NOTHING half-committed", async () => {
    // Any valid context; the injected conflict fires on every claim.
    h.loadUltraScheduleContext.mockResolvedValue(CTX_RESNAP_2);
    h.slotConflictClaims = 99; // far exceeds the bound → every attempt conflicts
    const errSpy = vi.spyOn(console, "error").mockImplementation(() => {});

    const res = await dispatchUltraPost({ postId: POST_ID, now: NOW });

    // Retryable failure (generic tx failure), NOT ok and NOT a lost-race reason.
    expect(res.ok).toBe(false);
    expect(res.reason).toBeUndefined();
    expect(res.error).toBeTruthy();

    // Bounded: EXACTLY MAX_DISPATCH_SLOT_CONFLICT_RETRIES (4) claim attempts.
    expect(claimCalls()).toHaveLength(4);

    // Nothing half-committed — the tx rolled back on every conflict.
    expect(postRow().status).toBe("PENDING_APPROVAL");
    expect(postRow().publishJobId).toBeNull();
    expect(postRow().scheduledAt).toBeNull();
    expect(targetRows().every((t) => t.status === "PENDING_APPROVAL")).toBe(true);
    expect(warmupRows()).toHaveLength(0);
    expect(h.postQueueAdd).not.toHaveBeenCalled();
    // Ops is alerted once the bounded retries exhaust (the enqueued alert email).
    expect(h.enqueueEmail).toHaveBeenCalledTimes(1);
    errSpy.mockRestore();
  });
});
