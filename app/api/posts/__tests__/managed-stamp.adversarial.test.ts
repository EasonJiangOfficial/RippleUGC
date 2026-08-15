/**
 * app/api/posts/__tests__/managed-stamp.adversarial.test.ts — W1.
 *
 * POST /api/posts stamps `vaGridManaged: true` on the created ScheduledPost IFF
 * the row is VA-grid-managed (ULTRA creator → brand campaign), so the narrowed
 * partial slot-unique index constrains ONLY managed rows. A non-managed create
 * must leave the discriminator unset (default false) so ordinary planner
 * placeholders can freely share an instant.
 *
 * Drives the REAL route with a controllable snap gate + a create spy (mirrors the
 * from-drive-batch snap-wiring harness).
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

const store = vi.hoisted(() => ({ seq: 0, created: [] as Array<Record<string, unknown>> }));

// Shared create impl — used by BOTH the plain (non-managed) prisma.scheduledPost
// .create AND the managed createManagedUltraPost mock's createPost callback.
const createImpl = vi.hoisted(
  () =>
    async ({ data }: { data: Record<string, unknown> }) => {
      const id = `post-${++store.seq}`;
      const rec = { id, ...data };
      store.created.push(rec);
      // Shape the route reads after create (campaign omitted → simple response).
      return { ...rec, campaign: null, user: { name: "C", email: "c@example.com" }, targets: [] };
    },
);

const db = vi.hoisted(() => ({
  user: { findUnique: vi.fn() },
  video: { findFirst: vi.fn() },
  // `count` backs the accounts-gate (lib/posts/require-linked-account-campaign.ts).
  connectedAccount: { findMany: vi.fn(), count: vi.fn() },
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

const sessionMock = vi.hoisted(() => ({ requireSession: vi.fn(), resolveActingUserId: vi.fn() }));
vi.mock("@/lib/session", () => ({ requireSession: sessionMock.requireSession }));
vi.mock("@/lib/community", () => ({ resolveActingUserId: sessionMock.resolveActingUserId }));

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

const mintMock = vi.hoisted(() => vi.fn(async () => {}));
vi.mock("@/lib/ultra/dispatch-effects", () => ({ mintWarmupTasks: mintMock }));

const queueMocks = vi.hoisted(() => ({ postQueueAdd: vi.fn(), enqueuePostReminder: vi.fn() }));
vi.mock("@/lib/queue", () => ({
  postQueue: { add: queueMocks.postQueueAdd },
  enqueuePostReminder: queueMocks.enqueuePostReminder,
}));

const rateLimitMock = vi.hoisted(() => vi.fn());
vi.mock("@/lib/rate-limit", () => ({ checkRateLimit: rateLimitMock }));
vi.mock("@/lib/storage", () => ({ getPublicUrl: vi.fn(() => "https://x/y") }));
vi.mock("@/lib/posts/warmup-gate", () => ({ shouldScheduleWarmupAtCreation: vi.fn(() => false) }));
vi.mock("@/lib/va/warmup-reminder", () => ({ scheduleVaWarmupRemindersForUltraPost: vi.fn() }));
vi.mock("@/lib/approval/gate", () => ({ postNeedsApproval: vi.fn(() => false) }));
vi.mock("@/lib/messaging", () => ({ notifyApprovalRequest: vi.fn() }));

import { POST } from "@/app/api/posts/route";

const USER_ID = "user-1";
const ACCOUNT_ID = "acct-ig-1";
const CAMPAIGN_ID = "camp-brand";

function futureIso(): string {
  return new Date(Date.now() + 2 * 60 * 60 * 1000).toISOString();
}

function req(over: Record<string, unknown> = {}): NextRequest {
  return new NextRequest("http://localhost/api/posts", {
    method: "POST",
    body: JSON.stringify({
      videoId: "vid-1",
      description: "hello",
      scheduledAt: futureIso(),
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
  store.created.length = 0;
  sessionMock.requireSession.mockResolvedValue({ userId: USER_ID, error: null });
  rateLimitMock.mockResolvedValue({ allowed: true });
  planMocks.canCreatePost.mockResolvedValue({ allowed: true });
  planMocks.incrementPostUsage.mockResolvedValue(undefined);
  db.user.findUnique.mockResolvedValue({ id: USER_ID, plan: "ULTRA" });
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
  db.scheduledPost.update.mockResolvedValue({});
  queueMocks.postQueueAdd.mockResolvedValue(undefined);
  queueMocks.enqueuePostReminder.mockResolvedValue(undefined);
  // Managed path: run the route's createPost callback so the REAL create data
  // (incl. the vaGridManaged stamp) flows through, then return a resolved slot.
  snapMocks.createManagedUltraPost.mockImplementation(
    async (args: { createPost: (tx: unknown, slot: Date) => Promise<Record<string, unknown>> }) => {
      const slot = new Date(Date.now() + 3 * 60 * 60 * 1000);
      const post = await args.createPost(db, slot);
      return { ok: true, post, slot, vaUserId: "va-1", warmupPreMin: 10, warmupPostMin: 5 };
    },
  );
});

describe("POST /api/posts — vaGridManaged stamp (W1)", () => {
  it("a VA-grid-managed row is stamped vaGridManaged: true", async () => {
    snapMocks.isVaGridManaged.mockReturnValue(true);

    const res = await POST(req());
    expect(res.status).toBe(201);

    // The managed create path ran through createManagedUltraPost.
    expect(snapMocks.createManagedUltraPost).toHaveBeenCalledTimes(1);
    expect(store.created).toHaveLength(1);
    expect(store.created[0].vaGridManaged).toBe(true);
    expect(store.created[0].campaignId).toBe(CAMPAIGN_ID);
  });

  it("a NON-managed row does NOT set vaGridManaged (stays default false)", async () => {
    snapMocks.isVaGridManaged.mockReturnValue(false);

    const res = await POST(req());
    expect(res.status).toBe(201);

    // Non-managed: the locked helper is bypassed, plain create used.
    expect(snapMocks.createManagedUltraPost).not.toHaveBeenCalled();
    expect(store.created).toHaveLength(1);
    expect(store.created[0].vaGridManaged).toBeUndefined();
  });

  it("the VA-context FALLBACK path (createManagedUltraPost returns vaUserId: null) STILL stamps vaGridManaged", async () => {
    // A misconfigured VA/profile makes createManagedUltraPost fall back (no grid
    // resolved) → it returns vaUserId: null with no warmup leads. The row still
    // ENTERED the managed protocol, so it must be stamped so the partial
    // slot-unique index constrains it. Assert the stamp is independent of the
    // resolved-slot / vaUserId result.
    snapMocks.isVaGridManaged.mockReturnValue(true);
    snapMocks.createManagedUltraPost.mockImplementation(
      async (args: { createPost: (tx: unknown, slot: Date) => Promise<Record<string, unknown>> }) => {
        const slot = new Date(Date.now() + 3 * 60 * 60 * 1000);
        const post = await args.createPost(db, slot);
        return { ok: true, post, slot, vaUserId: null, warmupPreMin: null, warmupPostMin: null };
      },
    );

    const res = await POST(req());
    expect(res.status).toBe(201);

    expect(snapMocks.createManagedUltraPost).toHaveBeenCalledTimes(1);
    expect(store.created).toHaveLength(1);
    // The DECISIVE property: even with vaUserId null (fallback), the row is stamped.
    expect(store.created[0].vaGridManaged).toBe(true);
  });
});
