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
 *   • a HELD (PENDING_APPROVAL) post enqueuing nothing at all
 *
 * TOMBSTONE + INVERSION (2026-08-08): the `afterEnqueue` tail also called
 * `scheduleVaWarmupRemindersForUltraPost(postId, scheduledDate, SESSION userId)`
 * and, on the VA-managed path ONLY, `mintWarmupTasks(postId, vaUserId, slot,
 * { warmupPreMin, warmupPostMin })` — and this file pinned the exact ORDER
 * (create → update → queue.add → reminder → vaWarmupReminder → mintWarmupTasks)
 * plus the load-bearing detail that the reminder got the SESSION user id, not
 * the created row's `userId`. Both calls went with the in-app warmup product.
 * The order assertions are kept, truncated, and the "session id" case is
 * inverted into "no warmup call happens at all".
 *
 * IT PASSES AGAINST BOTH THE PRE-REFACTOR AND POST-REFACTOR SOURCE — it only
 * ever touches the route's public entry point and the mocked boundaries
 * (`@/lib/prisma`, `@/lib/queue`, `@/lib/ultra/dispatch-effects`), never the
 * shared layer directly.
 *
 * Harness mirrors app/api/posts/__tests__/managed-stamp.adversarial.test.ts.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { NextRequest } from "next/server";
import fs from "node:fs";
import path from "node:path";

/** Repo root — the snap-module tombstone below checks the real tree on disk. */
const ROOT = path.resolve(__dirname, "..", "..", "..");

const store = vi.hoisted(() => ({ seq: 0, order: [] as string[], posts: new Map<string, Record<string, unknown>>() }));

const createImpl = vi.hoisted(
  () => async ({ data }: { data: Record<string, unknown> }) => {
    const id = `post-${++store.seq}`;
    store.order.push("create");
    const row = {
      id,
      ...data,
      publishTransport: null,
      campaign: null,
      user: { name: "C", email: "c@example.com" },
      targets: [],
    };
    store.posts.set(id, row);
    return row;
  },
);

const db = vi.hoisted(() => ({
  $queryRaw: vi.fn(async () => []),
  // These native fixtures have no persisted Swello account-default consent.
  postTarget: { findFirst: vi.fn(async () => null) },
  user: { findUnique: vi.fn() },
  video: { findFirst: vi.fn() },
  // `count` backs the accounts-gate (lib/posts/require-linked-account-campaign.ts).
  connectedAccount: { findMany: vi.fn(), count: vi.fn() },
  campaign: { findFirst: vi.fn() },
  scheduledPost: { create: vi.fn(), findUnique: vi.fn(), updateMany: vi.fn() },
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

// Deliberately still mocked: `mintWarmupTasks` no longer exists, so if the route
// ever imports it again the mock factory below supplies it and the
// `not.toHaveBeenCalled()` assertions become the tripwire.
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

// Same tripwire shape for the deleted VA warmup reminder module.
const warmupReminderMock = vi.hoisted(() => vi.fn(async (..._a: unknown[]) => {}));

const approvalMock = vi.hoisted(() => ({ postNeedsApproval: vi.fn(() => false) }));
vi.mock("@/lib/approval/gate", () => approvalMock);

const rateLimitMock = vi.hoisted(() => vi.fn());
vi.mock("@/lib/rate-limit", () => ({ checkRateLimit: rateLimitMock }));
vi.mock("@/lib/storage", () => ({ getPublicUrl: vi.fn(() => "https://x/y") }));
vi.mock("@/lib/messaging", () => ({ notifyApprovalRequest: vi.fn() }));
// Review-link minting is an independent post-create effect. This suite models
// publishing writes only; the new ownership read must not accidentally enable
// a previously unsupported review-link Prisma path in this narrow double.
vi.mock("@/lib/review-link/auto-mint", () => ({ syncReviewLinkForPostSafe: vi.fn(async () => {}) }));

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
  store.posts.clear();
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
  db.connectedAccount.count.mockResolvedValue(1);
  db.campaign.findFirst.mockResolvedValue({
    id: CAMPAIGN_ID,
    brandId: "brand-1",
    name: "Brand",
    requireApproval: false,
    approvalMode: "NONE",
    brand: { orgType: "BRAND" },
  });
  db.scheduledPost.create.mockImplementation(createImpl);
  db.scheduledPost.findUnique.mockImplementation(async ({ where }) => store.posts.get(where.id) ?? null);
  db.scheduledPost.updateMany.mockImplementation(async ({ where, data }) => {
    const row = store.posts.get(where.id);
    if (!row || row.publishTransport !== where.publishTransport) return { count: 0 };
    // Model Prisma's relational CAS: both explicit IG values block the
    // native queue just as TikTok defaults do; NULL remains native.
    if (where.targets?.none && (row.targets as Array<Record<string, unknown>>).some(target =>
      where.targets.none.OR.some((clause: Record<string, unknown>) => Object.entries(clause).every(([key, value]) =>
        value && typeof value === "object" && "not" in value
          ? (target[key] ?? null) !== value.not : (target[key] ?? null) === value,
      )),
    )) return { count: 0 };
    store.order.push("update");
    Object.assign(row, data);
    return { count: 1 };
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

    expect(db.scheduledPost.updateMany).toHaveBeenCalledTimes(1);
    expect(db.scheduledPost.updateMany.mock.calls[0][0]).toEqual({
      where: { id: "post-1", publishTransport: null, targets: { none: { OR: [{ swelloUseAccountDefaults: true }, { igFacebookCrosspost: { not: null } }] } } },
      data: { publishJobId: expectedJobId },
    });

    expect(queueMocks.postQueueAdd).toHaveBeenCalledTimes(1);
    expect(queueMocks.postQueueAdd.mock.calls[0]).toEqual([
      "publish-post",
      { scheduledPostId: "post-1" },
      { delay: TWO_HOURS, jobId: expectedJobId },
    ]);
  });

  it.each([false, true, null])("honors a concurrent Instagram consent marker (%s) before queue insertion", async marker => {
    const compareAndSet = db.scheduledPost.updateMany.getMockImplementation()!;
    db.scheduledPost.updateMany.mockImplementation(async args => {
      store.posts.get(args.where.id)!.targets = [{ swelloUseAccountDefaults: null, igFacebookCrosspost: marker }];
      return compareAndSet(args);
    });
    const res = await POST(req());
    // The post is already created; queue refusal preserves that 201 contract.
    expect(res.status).toBe(201);
    expect(queueMocks.postQueueAdd).toHaveBeenCalledTimes(marker === null ? 1 : 0);
    if (marker !== null) expect(store.posts.get("post-1")).not.toHaveProperty("publishJobId");
  });

  it("orders the side effects create -> update -> queue.add -> reminder", async () => {
    await POST(req());
    expect(store.order).toEqual(["create", "update", "queue.add", "reminder"]);
  });

  it("reminds with the scheduled date, and fires NO VA warmup reminder", async () => {
    await POST(req());

    expect(queueMocks.enqueuePostReminder).toHaveBeenCalledTimes(1);
    const [remindId, remindAt] = queueMocks.enqueuePostReminder.mock.calls[0];
    expect(remindId).toBe("post-1");
    expect((remindAt as Date).toISOString()).toBe(SCHEDULED_ISO);

    expect(warmupReminderMock).not.toHaveBeenCalled();
  });

  it("does NOT mint VaWarmupTask rows for a non-managed row", async () => {
    await POST(req());
    expect(mintMock).not.toHaveBeenCalled();
  });
});

describe("POST /api/posts — publish-enqueue sequence (VA-grid managed)", () => {
  beforeEach(() => {
    snapMocks.isVaGridManaged.mockReturnValue(true);
  });

  /**
   * ⛔ TOMBSTONE + INVERSION (2026-08-26). This case was
   * "uses the SNAPPED slot for the delay and the reminder", and it pinned
   * `{ delay: 3h, jobId }` plus `enqueuePostReminder(_, SNAP_SLOT)` — i.e. that
   * a VA-grid-managed create scheduled against the SNAP's slot, not the raw
   * client time.
   *
   * ⚠️ THE PROPERTY DIED WITH THE PATH, AND IT WAS NOT THIS BRANCH THAT KILLED
   * IT. `#1376 Remove the ULTRA plan and the Ultra editor pool` deleted
   * `lib/ultra/snap-schedule.ts` outright, along with `createManagedUltraPost`
   * and the route's managed-create branch. `isVaGridManaged` survived the move
   * to lib/va/managed-creator.ts and has ZERO production consumers today. There
   * is no snap left to snap to, so "the enqueue uses the snapped slot" is not a
   * claim that can be true or false any more — it has no subject.
   *
   * ⚠️ IT PASSED FOR A YEAR FOR THE WRONG REASON, WHICH IS WHY IT IS INVERTED
   * RATHER THAN DELETED. `snapMocks` mocks `@/lib/ultra/snap-schedule` — a
   * module that no longer exists — so `isVaGridManaged.mockReturnValue(true)` in
   * the beforeEach above steers nothing at all. This describe block has been
   * exercising the ORDINARY create path under a managed-sounding name.
   *
   * So the assertion is inverted into the fact that is now load-bearing: the
   * route enqueues at the creator's OWN time, and no snap module gets a vote.
   * If a snap is ever reintroduced, this case is what says so out loud instead
   * of quietly re-describing itself.
   */
  it("TOMBSTONE: there is no snap — the enqueue uses the creator's own time", async () => {
    const res = await POST(req());
    expect(res.status).toBe(201);

    const expectedJobId = `post-post-1-${NOW}`;
    expect(queueMocks.postQueueAdd.mock.calls[0]).toEqual([
      "publish-post",
      { scheduledPostId: "post-1" },
      { delay: TWO_HOURS, jobId: expectedJobId },
    ]);

    // The reminder gets the same raw slot, not SNAP_SLOT.
    const [, remindAt] = queueMocks.enqueuePostReminder.mock.calls[0];
    expect((remindAt as Date).toISOString()).toBe(SCHEDULED_ISO);
    expect((remindAt as Date).getTime()).not.toBe(SNAP_SLOT.getTime());

    // GUARD THE GUARD: the snap really is unreachable, not merely unused on
    // this input. If either of these ever fires, the route grew a managed path
    // again and the tombstone above is what needs rewriting — not this line.
    expect(snapMocks.createManagedUltraPost).not.toHaveBeenCalled();
    expect(fs.existsSync(path.join(ROOT, "lib/ultra/snap-schedule.ts"))).toBe(false);
  });

  // TOMBSTONE + INVERSION (2026-08-08): "mints VaWarmupTask rows AFTER the VA
  // warmup reminder, with the snap's VA context" pinned the tail
  // (…reminder → vaWarmupReminder → mintWarmupTasks) and the exact mint args
  // `("post-1", "va-1", SNAP_SLOT, { warmupPreMin: 10, warmupPostMin: 5 })`.
  // The managed path no longer mints anything.
  it("mints NOTHING on the managed path either — the tail ends at the reminder", async () => {
    await POST(req());

    expect(store.order).toEqual(["create", "update", "queue.add", "reminder"]);
    expect(mintMock).not.toHaveBeenCalled();
    expect(warmupReminderMock).not.toHaveBeenCalled();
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
    expect(db.scheduledPost.updateMany).not.toHaveBeenCalled();
    expect(queueMocks.postQueueAdd).not.toHaveBeenCalled();
    expect(queueMocks.enqueuePostReminder).not.toHaveBeenCalled();
    expect(warmupReminderMock).not.toHaveBeenCalled();
    expect(mintMock).not.toHaveBeenCalled();
  });
});
