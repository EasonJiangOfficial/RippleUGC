/**
 * app/api/posts/__tests__/scheduling-enqueue-parity.test.ts
 *
 * CHARACTERISATION TEST for the shared-scheduling-layer refactor.
 *
 * `POST /api/posts` used to inline the five-line mint/persist/enqueue/remind
 * sequence; it now calls `lib/scheduling/enqueue.ts`. Nothing a caller can
 * observe may change. This file pins the observable effects of the real route
 * so the refactor is provably behaviour-preserving:
 *
 *   • the `publishJobId` written to the row, and its exact `post-<id>-<now>` format
 *   • that write happening BEFORE `postQueue.add`
 *   • the queue name, payload and `{ delay, jobId }` options
 *   • `enqueuePostReminder(postId, scheduledDate)`
 *   • `scheduleVaWarmupRemindersForUltraPost(postId, scheduledDate, sessionUserId)`
 *   • `mintWarmupTasks` ONLY on the VA-managed path
 *   • a HELD (PENDING_APPROVAL) post enqueuing nothing at all
 *
 * IT PASSES AGAINST BOTH THE PRE-REFACTOR AND POST-REFACTOR SOURCE — it only
 * ever touches the route's public entry point and the mocked boundaries
 * (`@/lib/prisma`, `@/lib/queue`, `@/lib/va/warmup-reminder`,
 * `@/lib/ultra/dispatch-effects`), never the shared layer directly.
 *
 * Harness mirrors app/api/posts/__tests__/managed-stamp.adversarial.test.ts.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { NextRequest } from "next/server";

const store = vi.hoisted(() => ({ seq: 0, order: [] as string[] }));

const createImpl = vi.hoisted(
  () => async ({ data }: { data: Record<string, unknown> }) => {
    const id = `post-${++store.seq}`;
    store.order.push("create");
    return {
      id,
      ...data,
      campaign: null,
      user: { name: "C", email: "c@example.com" },
      targets: [],
    };
  },
);

const db = vi.hoisted(() => ({
  user: { findUnique: vi.fn() },
  video: { findFirst: vi.fn() },
  connectedAccount: { findMany: vi.fn() },
  campaign: { findFirst: vi.fn() },
  scheduledPost: { create: vi.fn(), update: vi.fn() },
  /**
   * The credit debit joins the insert's transaction (lib/scheduling/hooks.ts),
   * so the non-managed create path now opens one. Pass the same stub straight
   * through: this suite asserts scheduling wiring, and running the callback
   * inline preserves exactly the call sequence it was written against.
   */
  $transaction: async (fn: (tx: unknown) => unknown) => fn(db),
}));
vi.mock("@/lib/prisma", () => ({ prisma: db }));

const sessionMock = vi.hoisted(() => ({
  requireSession: vi.fn(),
  resolveActingUserId: vi.fn(),
}));
vi.mock("@/lib/session", () => ({ requireSession: sessionMock.requireSession }));
vi.mock("@/lib/community", () => ({
  resolveActingUserId: sessionMock.resolveActingUserId,
}));

const planMocks = vi.hoisted(() => ({
  canCreatePost: vi.fn(),
  incrementPostUsage: vi.fn(),
  EFFECTIVE_PLAN_SELECT: {},
  /**
   * The route resolves the EFFECTIVE plan and hands it to the scheduling seam.
   * FREE is not credit-metered, so the credit gate returns before any balance
   * read — keeping this suite about scheduling, which is what it tests.
   */
  effectivePlan: vi.fn(() => "FREE"),
}));
vi.mock("@/lib/plan", () => planMocks);

const snapMocks = vi.hoisted(() => ({
  isVaGridManaged: vi.fn(),
  createManagedUltraPost: vi.fn(),
}));
vi.mock("@/lib/ultra/snap-schedule", () => snapMocks);

const mintMock = vi.hoisted(() => vi.fn(async (..._a: unknown[]) => {}));
vi.mock("@/lib/ultra/dispatch-effects", () => ({ mintWarmupTasks: mintMock }));

const queueMocks = vi.hoisted(() => ({
  postQueueAdd: vi.fn(),
  enqueuePostReminder: vi.fn(),
}));
vi.mock("@/lib/queue", () => ({
  postQueue: { add: queueMocks.postQueueAdd },
  enqueuePostReminder: queueMocks.enqueuePostReminder,
}));

const warmupReminderMock = vi.hoisted(() => vi.fn(async (..._a: unknown[]) => {}));
vi.mock("@/lib/va/warmup-reminder", () => ({
  scheduleVaWarmupRemindersForUltraPost: warmupReminderMock,
}));

const approvalMock = vi.hoisted(() => ({ postNeedsApproval: vi.fn(() => false) }));
vi.mock("@/lib/approval/gate", () => approvalMock);

const rateLimitMock = vi.hoisted(() => vi.fn());
vi.mock("@/lib/rate-limit", () => ({ checkRateLimit: rateLimitMock }));
vi.mock("@/lib/storage", () => ({ getPublicUrl: vi.fn(() => "https://x/y") }));
vi.mock("@/lib/posts/warmup-gate", () => ({
  shouldScheduleWarmupAtCreation: vi.fn(() => false),
}));
vi.mock("@/lib/messaging", () => ({ notifyApprovalRequest: vi.fn() }));

import { POST } from "@/app/api/posts/route";

const USER_ID = "user-1";
const ACCOUNT_ID = "acct-ig-1";
const CAMPAIGN_ID = "camp-brand";

/** Fixed clock so the minted jobId is exactly predictable. */
const NOW = new Date("2026-08-01T12:00:00.000Z").getTime();
/** NOW + 2h — comfortably past the route's 30s non-managed buffer. */
const SCHEDULED_ISO = "2026-08-01T14:00:00.000Z";
const TWO_HOURS = 2 * 60 * 60 * 1000;
/** The slot the managed-snap mock resolves to: NOW + 3h. */
const SNAP_SLOT = new Date(NOW + 3 * 60 * 60 * 1000);

function req(over: Record<string, unknown> = {}): NextRequest {
  return new NextRequest("http://localhost/api/posts", {
    method: "POST",
    body: JSON.stringify({
      videoId: "vid-1",
      description: "hello",
      scheduledAt: SCHEDULED_ISO,
      accountIds: [ACCOUNT_ID],
      campaignId: CAMPAIGN_ID,
      ...over,
    }),
    headers: { "content-type": "application/json" },
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  store.seq = 0;
  store.order.length = 0;
  vi.spyOn(Date, "now").mockReturnValue(NOW);

  sessionMock.requireSession.mockResolvedValue({ userId: USER_ID, error: null });
  rateLimitMock.mockResolvedValue({ allowed: true });
  planMocks.canCreatePost.mockResolvedValue({ allowed: true });
  planMocks.incrementPostUsage.mockResolvedValue(undefined);
  approvalMock.postNeedsApproval.mockReturnValue(false);
  // Spec Q17 deleted the ULTRA tier this fixture used to carry, and that plan
  // was doing invisible work here: it was NOT credit-metered, so the debit in
  // `recordScheduledPostPublishable` short-circuited before touching the DB.
  // A FREE creator keeps that property (and AUTO_PUBLISH routing) so this suite
  // still asserts the scheduling wiring it was written for, not the credit
  // engine. `managedByVa: null` is the roster relation the route now selects —
  // whether the row is VA-grid managed is driven by the `isVaGridManaged` mock
  // below, exactly as before.
  db.user.findUnique.mockResolvedValue({
    id: USER_ID,
    plan: "FREE",
    trialEndsAt: null,
    stripeSubscriptionId: null,
    trialDecisionMade: true,
    managedByVa: null,
  });
  db.video.findFirst.mockResolvedValue({ id: "vid-1", userId: USER_ID });
  db.connectedAccount.findMany.mockResolvedValue([
    { id: ACCOUNT_ID, userId: USER_ID, platform: "INSTAGRAM", username: "ig_user" },
  ]);
  db.campaign.findFirst.mockResolvedValue({
    id: CAMPAIGN_ID,
    brandId: "brand-1",
    name: "Brand",
    requireApproval: false,
    approvalMode: "NONE",
    brand: { orgType: "BRAND" },
  });
  db.scheduledPost.create.mockImplementation(createImpl);
  db.scheduledPost.update.mockImplementation(async () => {
    store.order.push("update");
    return {};
  });
  queueMocks.postQueueAdd.mockImplementation(async () => {
    store.order.push("queue.add");
    return {};
  });
  queueMocks.enqueuePostReminder.mockImplementation(async () => {
    store.order.push("reminder");
  });
  warmupReminderMock.mockImplementation(async () => {
    store.order.push("vaWarmupReminder");
  });
  mintMock.mockImplementation(async () => {
    store.order.push("mintWarmupTasks");
  });
  snapMocks.isVaGridManaged.mockReturnValue(false);
  snapMocks.createManagedUltraPost.mockImplementation(
    async (args: {
      createPost: (tx: unknown, slot: Date) => Promise<Record<string, unknown>>;
    }) => {
      const post = await args.createPost(db, SNAP_SLOT);
      return {
        ok: true,
        post,
        slot: SNAP_SLOT,
        vaUserId: "va-1",
        warmupPreMin: 10,
        warmupPostMin: 5,
      };
    },
  );
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("POST /api/posts — publish-enqueue sequence (non-managed)", () => {
  it("stamps publishJobId = post-<id>-<now> and queues that same jobId", async () => {
    const res = await POST(req());
    expect(res.status).toBe(201);

    const expectedJobId = `post-post-1-${NOW}`;

    expect(db.scheduledPost.update).toHaveBeenCalledTimes(1);
    expect(db.scheduledPost.update.mock.calls[0][0]).toEqual({
      where: { id: "post-1" },
      data: { publishJobId: expectedJobId },
    });

    expect(queueMocks.postQueueAdd).toHaveBeenCalledTimes(1);
    expect(queueMocks.postQueueAdd.mock.calls[0]).toEqual([
      "publish-post",
      { scheduledPostId: "post-1" },
      { delay: TWO_HOURS, jobId: expectedJobId },
    ]);
  });

  it("orders the side effects create -> update -> queue.add -> reminder -> vaWarmupReminder", async () => {
    await POST(req());
    expect(store.order).toEqual([
      "create",
      "update",
      "queue.add",
      "reminder",
      "vaWarmupReminder",
    ]);
  });

  it("reminds with the scheduled date, and passes the SESSION user id to the VA warmup reminder", async () => {
    await POST(req());

    expect(queueMocks.enqueuePostReminder).toHaveBeenCalledTimes(1);
    const [remindId, remindAt] = queueMocks.enqueuePostReminder.mock.calls[0];
    expect(remindId).toBe("post-1");
    expect((remindAt as Date).toISOString()).toBe(SCHEDULED_ISO);

    expect(warmupReminderMock).toHaveBeenCalledTimes(1);
    const [waId, waAt, waUser] = warmupReminderMock.mock.calls[0] as [
      string,
      Date,
      string,
    ];
    expect(waId).toBe("post-1");
    expect(waAt.toISOString()).toBe(SCHEDULED_ISO);
    expect(waUser).toBe(USER_ID);
  });

  it("does NOT mint VaWarmupTask rows for a non-managed row", async () => {
    await POST(req());
    expect(mintMock).not.toHaveBeenCalled();
  });

  it("passes the SESSION user id — NOT the created row's userId — to the VA warmup reminder", async () => {
    // These two are the same value on the happy path, which makes the
    // distinction invisible to the tests above. Force them apart so the
    // assertion actually pins WHICH id the route reads. (Verified
    // non-vacuous: swapping the route to `post.userId` turns this red.)
    db.scheduledPost.create.mockImplementation(async ({ data }: { data: Record<string, unknown> }) => {
      store.order.push("create");
      return {
        ...data,
        id: "post-1",
        userId: "row-owner-not-session",
        campaign: null,
        user: { name: "C", email: "c@example.com" },
        targets: [],
      };
    });

    await POST(req());

    expect(warmupReminderMock).toHaveBeenCalledTimes(1);
    expect(warmupReminderMock.mock.calls[0][2]).toBe(USER_ID);
    expect(warmupReminderMock.mock.calls[0][2]).not.toBe("row-owner-not-session");
  });
});

describe("POST /api/posts — publish-enqueue sequence (VA-grid managed)", () => {
  beforeEach(() => {
    snapMocks.isVaGridManaged.mockReturnValue(true);
  });

  it("uses the SNAPPED slot for the delay, the reminder and the warmup mint", async () => {
    const res = await POST(req());
    expect(res.status).toBe(201);

    const expectedJobId = `post-post-1-${NOW}`;
    expect(queueMocks.postQueueAdd.mock.calls[0]).toEqual([
      "publish-post",
      { scheduledPostId: "post-1" },
      { delay: 3 * 60 * 60 * 1000, jobId: expectedJobId },
    ]);

    const [, remindAt] = queueMocks.enqueuePostReminder.mock.calls[0];
    expect((remindAt as Date).getTime()).toBe(SNAP_SLOT.getTime());
  });

  it("mints VaWarmupTask rows AFTER the VA warmup reminder, with the snap's VA context", async () => {
    await POST(req());

    expect(store.order).toEqual([
      "create",
      "update",
      "queue.add",
      "reminder",
      "vaWarmupReminder",
      "mintWarmupTasks",
    ]);
    expect(mintMock).toHaveBeenCalledTimes(1);
    expect(mintMock.mock.calls[0]).toEqual([
      "post-1",
      "va-1",
      SNAP_SLOT,
      { warmupPreMin: 10, warmupPostMin: 5 },
    ]);
  });
});

describe("POST /api/posts — a HELD post enqueues nothing", () => {
  it("PENDING_APPROVAL: no publishJobId, no queue job, no reminders", async () => {
    approvalMock.postNeedsApproval.mockReturnValue(true);

    const res = await POST(req());
    expect(res.status).toBe(201);

    // The row exists but is deliberately unpublishable: the brand's approve
    // mints the job later (lib/messaging.handleApprovalDecision).
    expect(db.scheduledPost.create).toHaveBeenCalledTimes(1);
    expect(db.scheduledPost.update).not.toHaveBeenCalled();
    expect(queueMocks.postQueueAdd).not.toHaveBeenCalled();
    expect(queueMocks.enqueuePostReminder).not.toHaveBeenCalled();
    expect(warmupReminderMock).not.toHaveBeenCalled();
    expect(mintMock).not.toHaveBeenCalled();
  });
});
